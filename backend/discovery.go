package main

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"slices"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes"
)

const (
	instanceLabel  = "app.kubernetes.io/instance"
	componentLabel = "app.kubernetes.io/component"
	managedByLabel = "app.kubernetes.io/managed-by"
	helmChartLabel = "helm.sh/chart"

	everestInstanceLabel  = "core.openeverest.io/instance"
	everestComponentLabel = "core.openeverest.io/component"
)

var errPodNotInInstance = &statusError{status: http.StatusNotFound, message: "pod not found in instance"}

// componentPod is a pod together with the instance component it belongs to.
type componentPod struct {
	component string
	pod       corev1.Pod
}

// componentSelector selects the pods of one component in status.components.
type componentSelector struct {
	component string
	selector  labels.Selector
}

// podSelectors returns the disjoint selectors that together cover the
// instance's pods. Pods with the provider runtime's instance label always
// belong to it. Only while no components are reported are pods matched by the
// conventional label too; Helm releases carry that label as well, so pods
// marked as part of a chart are left out.
func podSelectors(name string, in *instance) ([]labels.Selector, error) {
	own, err := labels.Parse(everestInstanceLabel + "=" + name)
	if err != nil {
		return nil, badRequest("invalid instance")
	}
	if len(in.Status.Components) > 0 {
		return []labels.Selector{own}, nil
	}
	conventional, err := labels.Parse(fmt.Sprintf("%s=%s,!%s,!%s,%s!=Helm",
		instanceLabel, name, everestInstanceLabel, helmChartLabel, managedByLabel))
	if err != nil {
		return nil, badRequest("invalid instance")
	}
	return []labels.Selector{own, conventional}, nil
}

// instancePods returns the pods backing an instance, each with its component.
func instancePods(ctx context.Context, kube kubernetes.Interface, namespace, name string, in *instance) ([]componentPod, error) {
	selectors, err := podSelectors(name, in)
	if err != nil {
		return nil, err
	}
	components := componentSelectors(in)
	var res []componentPod
	for _, selector := range selectors {
		list, err := kube.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{LabelSelector: selector.String()})
		if err != nil {
			return nil, fmt.Errorf("list pods: %w", err)
		}
		for _, pod := range list.Items {
			res = append(res, componentPod{component: podComponent(pod, components), pod: pod})
		}
	}
	return res, nil
}

// instancePod returns a single pod, but only if it belongs to the instance, so a
// caller who can read one instance can't read logs of other pods in the namespace.
func instancePod(ctx context.Context, kube kubernetes.Interface, namespace, name, podName string, in *instance) (*corev1.Pod, error) {
	selectors, err := podSelectors(name, in)
	if err != nil {
		return nil, err
	}
	pod, err := kube.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, errPodNotInInstance
	}
	if err != nil {
		return nil, fmt.Errorf("get pod %s: %w", podName, err)
	}
	if !slices.ContainsFunc(selectors, func(s labels.Selector) bool { return s.Matches(labels.Set(pod.Labels)) }) {
		return nil, errPodNotInInstance
	}
	return pod, nil
}

// componentSelectors parses the pod selectors in status.components. They only
// name the component of a pod already known to be the instance's.
func componentSelectors(in *instance) []componentSelector {
	var selectors []componentSelector
	for _, c := range in.Status.Components {
		selector, err := labels.Parse(c.Selector)
		if c.Selector == "" || err != nil {
			continue
		}
		selectors = append(selectors, componentSelector{component: c.Name, selector: selector})
	}
	return selectors
}

// podComponent names the component a pod belongs to: the first whose selector
// matches, or else what the pod's own labels say.
func podComponent(pod corev1.Pod, components []componentSelector) string {
	for _, c := range components {
		if c.selector.Matches(labels.Set(pod.Labels)) {
			return c.component
		}
	}
	return cmp.Or(pod.Labels[everestComponentLabel], pod.Labels[componentLabel])
}
