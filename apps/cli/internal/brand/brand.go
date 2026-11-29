package brand

import (
	"fmt"
	"runtime"
)

const (
	Name                 = "marquekey"
	EnvPrefix            = "MARQUEKEY_"
	MinimumServerVersion = "0.0.1"
)

func UserAgent(version string) string {
	return fmt.Sprintf("%s/%s (%s/%s)", Name, version, runtime.GOOS, runtime.GOARCH)
}
