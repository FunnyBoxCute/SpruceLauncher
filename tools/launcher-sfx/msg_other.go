//go:build !windows

package main

import "fmt"

func messageBox(title, text string, isError bool) {
	kind := "INFO"
	if isError {
		kind = "ERROR"
	}
	fmt.Printf("[%s] %s\n%s\n", kind, title, text)
}
