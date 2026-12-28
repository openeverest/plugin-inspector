package main

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

type container struct {
	Name string `json:"name"`
	// Init marks a container that runs to completion before the others start.
	// Sidecars keep running, so they are not marked.
	Init     bool   `json:"init,omitempty"`
	Started  string `json:"started,omitempty"`
	Ready    bool   `json:"ready"`
	Restarts int32  `json:"restarts"`
	Status   string `json:"status"`
	Reason   string `json:"reason,omitempty"`
	// LastTermination is how the previous run ended, once the container restarted.
	LastTermination *termination `json:"lastTermination,omitempty"`
}

type termination struct {
	Reason   string `json:"reason,omitempty"`
	ExitCode int32  `json:"exitCode"`
	Finished string `json:"finished,omitempty"`
}

type component struct {
	Name string `json:"name"`
	// Component is the instance component the pod belongs to, e.g. engine or proxy.
	Component string `json:"component,omitempty"`
	Status    string `json:"status"`
	Reason    string `json:"reason,omitempty"`
	NodeName  string `json:"nodeName,omitempty"`
	Started   string `json:"started,omitempty"`
	Restarts  int32  `json:"restarts"`
	Ready     string `json:"ready"`
	// PodReady is the pod's own Ready condition. It turns false when the node is
	// lost, while the containers keep the state they last reported.
	PodReady   bool        `json:"podReady"`
	Containers []container `json:"containers"`
}

func toComponents(pods []componentPod) []component {
	res := make([]component, 0, len(pods))
	for _, p := range pods {
		c := toComponent(p.pod)
		c.Component = p.component
		res = append(res, c)
	}
	slices.SortFunc(res, func(a, b component) int {
		return cmp.Or(strings.Compare(a.Component, b.Component), strings.Compare(a.Name, b.Name))
	})
	return res
}

func toComponent(pod corev1.Pod) component {
	containers := podContainers(pod)
	var restarts int32
	ready, total := 0, 0
	for _, c := range containers {
		restarts += c.Restarts
		if c.Init {
			continue
		}
		total++
		if c.Ready {
			ready++
		}
	}

	comp := component{
		Name:       pod.Name,
		Status:     podStatus(pod),
		Reason:     podReason(pod),
		NodeName:   pod.Spec.NodeName,
		Restarts:   restarts,
		Ready:      fmt.Sprintf("%d/%d", ready, total),
		PodReady:   ready == total,
		Containers: containers,
	}
	if cond := findCondition(pod, corev1.PodReady); cond != nil {
		comp.PodReady = cond.Status == corev1.ConditionTrue
		if comp.Reason == "" && pod.Status.Phase == corev1.PodRunning && ready == total && !comp.PodReady {
			// The node controller gives no reason when it marks the pods of a lost node.
			comp.Reason = cmp.Or(cond.Reason, "NotReady")
		}
	}
	if pod.Status.StartTime != nil {
		comp.Started = formatTime(*pod.Status.StartTime)
	}
	return comp
}

// podContainers lists the containers and sidecars, then the init containers. It
// follows the spec, so containers the kubelet hasn't reported yet are included.
func podContainers(pod corev1.Pod) []container {
	res := make([]container, 0, len(pod.Spec.Containers)+len(pod.Spec.InitContainers))
	for _, c := range pod.Spec.Containers {
		res = append(res, toContainer(c.Name, pod.Status.ContainerStatuses))
	}
	var inits []container
	for _, c := range pod.Spec.InitContainers {
		item := toContainer(c.Name, pod.Status.InitContainerStatuses)
		if c.RestartPolicy != nil && *c.RestartPolicy == corev1.ContainerRestartPolicyAlways {
			res = append(res, item)
			continue
		}
		item.Init = true
		inits = append(inits, item)
	}
	return append(res, inits...)
}

func toContainer(name string, statuses []corev1.ContainerStatus) container {
	i := slices.IndexFunc(statuses, func(s corev1.ContainerStatus) bool { return s.Name == name })
	if i < 0 {
		return container{Name: name, Status: "Waiting"}
	}
	status := statuses[i]
	state := describeState(status.State)
	c := container{
		Name:     name,
		Ready:    status.Ready,
		Restarts: status.RestartCount,
		Status:   state.Status,
		Reason:   state.Reason,
		Started:  state.Started,
	}
	if last := status.LastTerminationState.Terminated; last != nil {
		c.LastTermination = &termination{Reason: last.Reason, ExitCode: last.ExitCode, Finished: formatTime(last.FinishedAt)}
	}
	return c
}

// podStatus is the pod's phase, or Terminating once it is being deleted, as kubectl shows it.
func podStatus(pod corev1.Pod) string {
	if pod.DeletionTimestamp != nil {
		return "Terminating"
	}
	return string(pod.Status.Phase)
}

func findCondition(pod corev1.Pod, conditionType corev1.PodConditionType) *corev1.PodCondition {
	for i := range pod.Status.Conditions {
		if pod.Status.Conditions[i].Type == conditionType {
			return &pod.Status.Conditions[i]
		}
	}
	return nil
}

// podReason is the one-word "why" kubectl shows in its STATUS column: an explicit
// pod reason (e.g. Evicted), an unschedulable pod, or the first stuck or failed container.
func podReason(pod corev1.Pod) string {
	if pod.Status.Reason != "" {
		return pod.Status.Reason
	}
	if cond := findCondition(pod, corev1.PodScheduled); cond != nil && cond.Status == corev1.ConditionFalse && cond.Reason != "" {
		return cond.Reason
	}
	for _, cs := range slices.Concat(pod.Status.InitContainerStatuses, pod.Status.ContainerStatuses) {
		if cs.State.Waiting != nil && cs.State.Waiting.Reason != "" {
			return cs.State.Waiting.Reason
		}
		if cs.State.Terminated != nil && cs.State.Terminated.ExitCode != 0 && cs.State.Terminated.Reason != "" {
			return cs.State.Terminated.Reason
		}
	}
	return ""
}

func formatTime(t metav1.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
