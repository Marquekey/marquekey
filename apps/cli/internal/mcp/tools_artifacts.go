package mcp

import (
	"context"
	"net/http"
	"net/url"
)

var artifactStatuses = []string{"draft", "published", "yanked"}

var listArtifactsSpec = Spec{
	Name:        "list_artifacts",
	Title:       "Artifacts",
	Description: "Lists the downloadable artifacts of a product with version, channel and status. Changes nothing.",
	Input: mergeArgs(listArgs, mergeArgs(productArg, map[string]any{
		"channel": StringArg("Channel, like stable."),
		"slug":    StringArg("Artifact slug."),
		"status":  EnumArg("Artifact status.", artifactStatuses...),
	})),
	Result:     []string{"artifacts", "nextCursor"},
	ReadOnly:   true,
	Idempotent: true,
}

func listArtifacts(ctx context.Context, c *Call) (any, error) {
	query := url.Values{}
	c.paging(query)
	setIf(query, "channel", c.Args.String("channel"))
	setIf(query, "slug", c.Args.String("slug"))
	setIf(query, "status", c.Args.Enum("status", "", artifactStatuses...))
	return c.listFrom(ctx, "/v1/artifacts", "artifacts", query, true)
}

var publishArtifactSpec = Spec{
	Name:        "publish_artifact",
	Title:       "Publish artifact",
	Description: "Publishes a draft artifact after the user confirms; needs distribution.artifacts." + writeSentence,
	Input: map[string]any{
		"artifact":       StringArg("Required. Artifact id."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required: []string{"artifact"},
	Result:   []string{"status", "confirmationId", "target", "summary", "response"},
}

func publishArtifact(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "publish_artifact"); handled {
		return result, err
	}
	id := c.Args.ID("artifact")
	conn, err := c.open(ctx, "artifact")
	if err != nil {
		return nil, err
	}
	return c.propose(ctx, conn, write{
		tool: "publish_artifact", operationID: "artifacts.publish", method: http.MethodPost,
		path: escaped("/v1/artifacts/%s/publish", id), resource: id,
		summary: "Publish artifact " + id,
		effects: []string{"customers whose license matches its access rules can download it", "the same version cannot be published again after a yank"},
	})
}

var yankArtifactSpec = Spec{
	Name:        "yank_artifact",
	Title:       "Yank artifact",
	Description: "Withdraws a published artifact, only after the user types its id in a form; it cannot be undone." + writeSentence,
	Input: map[string]any{
		"artifact":       StringArg("Required. Artifact id."),
		"reason":         StringArg("Why it is withdrawn."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required:    []string{"artifact"},
	Result:      []string{"status", "confirmationId", "target", "summary", "response"},
	Destructive: true,
}

func yankArtifact(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "yank_artifact"); handled {
		return result, err
	}
	id, reason := c.Args.ID("artifact"), c.Args.String("reason")
	conn, err := c.open(ctx, "artifact")
	if err != nil {
		return nil, err
	}
	var body map[string]any
	if reason != "" {
		body = map[string]any{"reason": reason}
	}
	return c.propose(ctx, conn, write{
		tool: "yank_artifact", operationID: "artifacts.yank", method: http.MethodPost,
		path: escaped("/v1/artifacts/%s/yank", id), body: body, resource: id, irreversible: true,
		summary: "Yank artifact " + id,
		effects: []string{"downloads of it stop and update checks skip it", "the same version cannot be published again"},
	})
}
