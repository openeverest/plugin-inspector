package main

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

var (
	running = corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}
	always  = corev1.ContainerRestartPolicyAlways
)

func waiting(reason string) corev1.ContainerState {
	return corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: reason}}
}

func terminated(reason string, exitCode int32) corev1.ContainerState {
	return corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: reason, ExitCode: exitCode}}
}

func TestToComponentStatus(t *testing.T) {
	now := metav1.Now()
	spec := corev1.PodSpec{
		InitContainers: []corev1.Container{{Name: "setup"}},
		Containers:     []corev1.Container{{Name: "db"}},
	}
	db := func(state corev1.ContainerState, ready bool) []corev1.ContainerStatus {
		return []corev1.ContainerStatus{{Name: "db", State: state, Ready: ready}}
	}
	setup := func(state corev1.ContainerState) []corev1.ContainerStatus {
		return []corev1.ContainerStatus{{Name: "setup", State: state}}
	}
	readyCondition := func(status corev1.ConditionStatus, reason string) []corev1.PodCondition {
		return []corev1.PodCondition{{Type: corev1.PodReady, Status: status, Reason: reason}}
	}

	cases := []struct {
		name     string
		deleted  bool
		status   corev1.PodStatus
		want     string
		reason   string
		ready    string
		podReady bool
	}{
		{
			name:   "healthy",
			status: corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: db(running, true), Conditions: readyCondition(corev1.ConditionTrue, "")},
			want:   "Running", ready: "1/1", podReady: true,
		},
		{
			name:   "node lost",
			status: corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: db(running, true), Conditions: readyCondition(corev1.ConditionFalse, "")},
			want:   "Running", reason: "NotReady", ready: "1/1",
		},
		{
			name:    "being deleted",
			deleted: true,
			status:  corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: db(running, true), Conditions: readyCondition(corev1.ConditionTrue, "")},
			want:    "Terminating", ready: "1/1", podReady: true,
		},
		{
			name:   "no container reported yet",
			status: corev1.PodStatus{Phase: corev1.PodPending},
			want:   "Pending", ready: "0/1",
		},
		{
			name: "init container crash loop",
			status: corev1.PodStatus{
				Phase:                 corev1.PodPending,
				InitContainerStatuses: setup(waiting("CrashLoopBackOff")),
				ContainerStatuses:     db(waiting("PodInitializing"), false),
			},
			want: "Pending", reason: "CrashLoopBackOff", ready: "0/1",
		},
		{
			name: "init container failed, not backing off yet",
			status: corev1.PodStatus{
				Phase:                 corev1.PodPending,
				InitContainerStatuses: setup(terminated("Error", 1)),
				ContainerStatuses:     db(waiting("PodInitializing"), false),
			},
			want: "Pending", reason: "Error", ready: "0/1",
		},
		{
			name:   "completed",
			status: corev1.PodStatus{Phase: corev1.PodSucceeded, ContainerStatuses: db(terminated("Completed", 0), false), Conditions: readyCondition(corev1.ConditionFalse, "PodCompleted")},
			want:   "Succeeded", ready: "0/1",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pod := corev1.Pod{Spec: spec, Status: tc.status}
			if tc.deleted {
				pod.DeletionTimestamp = &now
			}

			got := toComponent(pod)

			assert.Equal(t, tc.want, got.Status)
			assert.Equal(t, tc.reason, got.Reason)
			assert.Equal(t, tc.ready, got.Ready)
			assert.Equal(t, tc.podReady, got.PodReady)
		})
	}
}

func TestToComponentContainers(t *testing.T) {
	finished := metav1.NewTime(time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC))
	pod := corev1.Pod{
		Spec: corev1.PodSpec{
			InitContainers: []corev1.Container{{Name: "setup"}, {Name: "proxy", RestartPolicy: &always}},
			Containers:     []corev1.Container{{Name: "db"}},
		},
		Status: corev1.PodStatus{
			Phase: corev1.PodRunning,
			InitContainerStatuses: []corev1.ContainerStatus{
				{Name: "setup", Ready: true, RestartCount: 1, State: terminated("Completed", 0)},
				{Name: "proxy", Ready: true, State: running},
			},
			ContainerStatuses: []corev1.ContainerStatus{{
				Name: "db", RestartCount: 2, State: running,
				LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{
					Reason: "OOMKilled", ExitCode: 137, FinishedAt: finished,
				}},
			}},
		},
	}

	got := toComponent(pod)

	assert.Equal(t, "1/2", got.Ready, "sidecars count, init containers don't")
	assert.Equal(t, int32(3), got.Restarts)
	require.Len(t, got.Containers, 3)
	assert.Equal(t, "db", got.Containers[0].Name)
	assert.Equal(t, &termination{Reason: "OOMKilled", ExitCode: 137, Finished: "2026-01-02T03:04:05Z"}, got.Containers[0].LastTermination)
	assert.Equal(t, "proxy", got.Containers[1].Name)
	assert.False(t, got.Containers[1].Init)
	assert.Equal(t, "setup", got.Containers[2].Name)
	assert.True(t, got.Containers[2].Init)
}
