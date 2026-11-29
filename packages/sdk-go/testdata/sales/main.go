package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	marquekey "marquekey.com/go"
)

type command struct {
	Op        string   `json:"op"`
	Server    string   `json:"server"`
	Product   string   `json:"product"`
	PublicKey string   `json:"publicKey"`
	Roots     []string `json:"roots"`
	Dir       string   `json:"dir"`
	Now       int64    `json:"now"`
	ReturnURL string   `json:"returnUrl"`
	Code      string   `json:"code"`
	Key       string   `json:"key"`
	Slug      string   `json:"slug"`
	Channel   string   `json:"channel"`
	To        string   `json:"to"`
	Seconds   int64    `json:"seconds"`
	WaitMs    int64    `json:"waitMs"`
	Version   string   `json:"version"`
}

type update struct {
	Release string   `json:"release"`
	Version string   `json:"version"`
	Files   []string `json:"files"`
}

type answer struct {
	Link         string  `json:"link,omitempty"`
	State        string  `json:"state,omitempty"`
	Code         string  `json:"code,omitempty"`
	Status       int     `json:"status,omitempty"`
	ServerReason string  `json:"serverReason,omitempty"`
	Update       *update `json:"update,omitempty"`
}

func install(ctx context.Context, cfg marquekey.Config, input command) (answer, error) {
	license, err := marquekey.Load(ctx, cfg)
	if err != nil {
		return answer{}, err
	}
	defer license.Close()
	found, err := license.CheckUpdate(ctx, input.Slug, input.Channel)
	if err != nil || found == nil {
		return answer{}, err
	}
	result := update{Release: found.Release, Version: found.Version, Files: []string{}}
	for _, file := range found.Files {
		if err := license.Download(ctx, file.Path, input.To); err != nil {
			return answer{}, err
		}
		result.Files = append(result.Files, file.Path)
	}
	return answer{Update: &result}, nil
}

func background(ctx context.Context, cfg marquekey.Config, input command) (*marquekey.License, error) {
	cfg.AutoRefresh = true
	changed := make(chan struct{}, 1)
	license, err := marquekey.Load(ctx, cfg)
	if err != nil {
		return nil, err
	}
	license.OnChange(func(*marquekey.License) {
		select {
		case changed <- struct{}{}:
		default:
		}
	})
	select {
	case <-changed:
	case <-time.After(time.Duration(input.WaitMs) * time.Millisecond):
	}
	return license, nil
}

func run(input command) (answer, error) {
	ctx := context.Background()
	roots := input.Roots
	if len(roots) == 0 {
		roots = []string{input.PublicKey}
	}
	cfg := marquekey.Config{
		Product: input.Product, PublicKeys: roots, Server: input.Server,
		Storage: marquekey.FileStorage(input.Dir),
		Clock:   func() time.Time { return time.Unix(input.Now, 0) },
		Version: input.Version,
	}
	var license *marquekey.License
	var err error
	switch input.Op {
	case "update":
		return install(ctx, cfg, input)
	case "trialUrl":
		link, err := marquekey.TrialURL(cfg, marquekey.TrialOptions{ReturnURL: input.ReturnURL})
		return answer{Link: link}, err
	case "claimTrial":
		license, err = marquekey.ClaimTrial(ctx, cfg)
	case "redeem":
		license, err = marquekey.RedeemActivationCode(ctx, cfg, input.Code)
	case "activate":
		if license, err = marquekey.Load(ctx, cfg); err == nil {
			err = license.Activate(ctx, input.Key)
		}
	case "load":
		license, err = marquekey.Load(ctx, cfg)
	case "refresh":
		if license, err = marquekey.Load(ctx, cfg); err == nil {
			err = license.Refresh(ctx, "manual")
		}
	case "borrow":
		if license, err = marquekey.Load(ctx, cfg); err == nil {
			err = license.Borrow(ctx, input.Seconds)
		}
	case "release":
		if license, err = marquekey.Load(ctx, cfg); err == nil {
			err = license.Release(ctx)
		}
	case "background":
		license, err = background(ctx, cfg, input)
	default:
		err = fmt.Errorf("unknown op %s", input.Op)
	}
	if err != nil {
		return answer{}, err
	}
	defer license.Close()
	return answer{State: string(license.State()), ServerReason: license.ServerReason()}, nil
}

func main() {
	var input command
	if err := json.Unmarshal([]byte(os.Args[1]), &input); err != nil {
		panic(err)
	}
	result, err := run(input)
	var failure *marquekey.Error
	switch {
	case errors.As(err, &failure):
		result = answer{Code: string(failure.Code), Status: failure.Status}
	case err != nil:
		panic(err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		panic(err)
	}
}
