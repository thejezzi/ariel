package main

import (
	"os"
	"path/filepath"
)

func invocationPath(value string) string {
	if filepath.IsAbs(value) {
		return value
	}
	root := os.Getenv("INIT_CWD")
	if root == "" {
		root, _ = os.Getwd()
	}
	return filepath.Join(root, value)
}
