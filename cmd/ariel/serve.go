package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"

	"github.com/thejezzi/ariel/internal/docs"
	"github.com/urfave/cli/v3"
)

func runServer(_ context.Context, command *cli.Command) error {
	if command.NArg() > 1 {
		return fmt.Errorf("usage: ariel [options] [path]")
	}
	targetPath := command.Args().First()
	if targetPath == "" {
		targetPath = "."
	}
	target, err := docs.ResolveDocsTarget(invocationPath(targetPath))
	if err != nil {
		return err
	}
	server, err := docs.NewServer(docs.ServerOptions{
		DocsDir: target.DocsDir, SingleFile: target.SingleFile,
		Exclude:          optionStrings(command, "exclude"),
		RespectGitIgnore: optionBool(command, "git"), Watcher: optionBool(command, "watcher"),
	})
	if err != nil {
		return err
	}
	preferredPort := command.Int("port")
	listener, err := net.Listen("tcp", fmt.Sprintf(":%d", preferredPort))
	if err != nil {
		fmt.Fprintf(os.Stderr, "Port %d is busy, using a free port instead.\n", preferredPort)
		listener, err = net.Listen("tcp", ":0")
		if err != nil {
			return err
		}
	}
	actualPort := listener.Addr().(*net.TCPAddr).Port
	url := fmt.Sprintf("http://localhost:%d/%s", actualPort, server.StartPage())
	fmt.Fprintln(command.Root().Writer, url)
	if !optionBool(command, "no-open") {
		if err := openBrowser(url); err != nil {
			fmt.Fprintln(os.Stderr, err)
		}
	}
	return http.Serve(listener, server)
}

func openBrowser(url string) error {
	var command *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		command = exec.Command("open", url)
	case "windows":
		command = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	default:
		command = exec.Command("xdg-open", url)
	}
	return command.Start()
}
