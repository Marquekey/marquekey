package output

type CheckStep struct {
	Name       string `json:"name"`
	Result     string `json:"result"`
	Detail     string `json:"detail"`
	DurationMs int64  `json:"durationMs"`
	Code       string `json:"code,omitempty"`
	Next       []Next `json:"next,omitempty"`
}

type ProfileSummary struct {
	Name         string  `json:"name"`
	URL          string  `json:"url"`
	Product      string  `json:"product,omitempty"`
	Mode         string  `json:"mode,omitempty"`
	Credential   string  `json:"credential"`
	Storage      string  `json:"storage"`
	IsActive     bool    `json:"isActive"`
	Incompatible *string `json:"incompatible"`
}

type LoginResult struct {
	Profile      string      `json:"profile"`
	URL          string      `json:"url"`
	Product      string      `json:"product,omitempty"`
	Mode         string      `json:"mode,omitempty"`
	Credential   string      `json:"credential"`
	Storage      string      `json:"storage"`
	Incompatible *string     `json:"incompatible"`
	Steps        []CheckStep `json:"steps"`
}

type StatusResult struct {
	Steps    []CheckStep      `json:"steps"`
	Profiles []ProfileSummary `json:"profiles"`
}

type UseResult struct {
	Profile string `json:"profile"`
	Product string `json:"product,omitempty"`
	Mode    string `json:"mode,omitempty"`
}

type LogoutResult struct {
	Profiles []string `json:"profiles"`
}
