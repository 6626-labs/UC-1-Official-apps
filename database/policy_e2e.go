//go:build e2e

package main

import "net"

// The end-to-end build reaches a database on this computer. It is never built
// into the device.
func init() {
	defaultPolicy = func(net.IP) error { return nil }
}
