package contexts

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

const (
	SourceFlag = "flag"
	SourceFile = "context.json"
	DirName    = ".marquekey"
	FileName   = "context.json"
	ModeTest   = "test"
	ModeLive   = "live"
)

type Saved struct {
	Version int    `json:"version"`
	Profile string `json:"profile,omitempty"`
	Product string `json:"product,omitempty"`
	Mode    string `json:"mode,omitempty"`
}

type Folder struct {
	Root  string
	Path  string
	Saved *Saved
}

type Resolved struct {
	Product string
	Mode    string
	Source  string
}

func findRoot(start string) string {
	for dir := start; ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir
		}
		if filepath.Dir(dir) == dir {
			return start
		}
	}
}

func findFile(start string, root string) string {
	for dir := start; ; dir = filepath.Dir(dir) {
		candidate := filepath.Join(dir, DirName, FileName)
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
		if dir == root || filepath.Dir(dir) == dir {
			return ""
		}
	}
}

func Open(a *app.App) (*Folder, error) {
	cwd := a.Dir
	var err error
	if cwd == "" {
		cwd, err = os.Getwd()
	}
	if err != nil {
		return nil, output.Internal(err)
	}
	root := findRoot(cwd)
	folder := &Folder{Root: root, Path: filepath.Join(root, DirName, FileName)}
	if found := findFile(cwd, root); found != "" {
		folder.Path = found
		saved, err := read(found)
		if err != nil {
			return nil, err
		}
		folder.Saved = saved
	}
	return folder, nil
}

func read(path string) (*Saved, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, output.Internal(err)
	}
	saved := &Saved{}
	if err := json.Unmarshal(data, saved); err != nil {
		return nil, output.Fail("local_error", "%s is not valid JSON: %v", path, err)
	}
	if saved.Version != 1 {
		return nil, output.Fail("incompatible_cli", "%s has version %d, which this CLI does not know; update the CLI", path, saved.Version)
	}
	return saved, nil
}

func (f *Folder) Auth() auth.Folder {
	if f.Saved == nil {
		return auth.Folder{}
	}
	return auth.Folder{Profile: f.Saved.Profile}
}

func ValidMode(mode string) bool {
	return mode == ModeTest || mode == ModeLive
}

func (f *Folder) Resolve(a *app.App, profileMode string, profileProduct string) (*Resolved, error) {
	resolved := &Resolved{}
	if f.Saved != nil {
		resolved.Product, resolved.Mode, resolved.Source = f.Saved.Product, f.Saved.Mode, SourceFile
	}
	if resolved.Product == "" {
		resolved.Product = profileProduct
	}
	if resolved.Mode == "" {
		resolved.Mode = profileMode
	}
	if a.Flags.Product != "" {
		resolved.Product, resolved.Source = a.Flags.Product, SourceFlag
	}
	if a.Flags.Mode != "" {
		resolved.Mode, resolved.Source = a.Flags.Mode, SourceFlag
	}
	if resolved.Mode != "" && !ValidMode(resolved.Mode) {
		return nil, &output.Error{Code: "invalid_flag", Message: "--mode must be test or live", Exit: 2}
	}
	return resolved, nil
}

func Connect(ctx context.Context, a *app.App) (*auth.Connection, *Folder, error) {
	folder, err := Open(a)
	if err != nil {
		return nil, nil, err
	}
	conn, err := auth.Connect(ctx, a, folder.Auth())
	if err != nil {
		return nil, nil, err
	}
	var settings profiles.Profile
	if conn.Target.Settings != nil {
		settings = *conn.Target.Settings
	}
	resolved, err := folder.Resolve(a, settings.Mode, settings.Product)
	if err != nil {
		return nil, nil, err
	}
	conn.Client.Mode = resolved.Mode
	described := conn.Target.OutputContext()
	described.Product = resolved.Product
	described.Mode = resolved.Mode
	described.Source = resolved.Source
	a.Out.Context = described
	return conn, folder, nil
}
