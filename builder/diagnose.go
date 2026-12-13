package main

import (
	"slices"
	"strings"
)

// BuildDiagnosis 是对失败构建日志的结构化诊断，供前端展示一键修复按钮（配置国内源、清理缓存）和生成给 AI 的排错上下文。
type BuildDiagnosis struct {
	Category      string     `json:"category,omitempty"`
	Summary       string     `json:"summary"`
	SuggestedArgs []BuildArg `json:"suggestedArgs,omitempty"`
	CanPruneCache bool       `json:"canPruneCache,omitempty"`
}

type knownMirror struct {
	arg   string
	value string
	hosts []string
	label string
}

// knownMirrors 是构建器认识的常见下载源构建参数及国内镜像推荐值，用于构建失败诊断和日志提示。
var knownMirrors = []knownMirror{
	{
		arg:   "GOPROXY",
		value: "https://goproxy.cn,direct",
		hosts: []string{"proxy.golang.org"},
		label: "官方 Go 代理 proxy.golang.org",
	},
	{
		arg:   "NPM_REGISTRY",
		value: "https://registry.npmmirror.com",
		hosts: []string{"registry.npmjs.org"},
		label: "官方 npm 源 registry.npmjs.org",
	},
	{
		arg:   "PIP_INDEX_URL",
		value: "https://pypi.tuna.tsinghua.edu.cn/simple",
		hosts: []string{"pypi.org", "files.pythonhosted.org"},
		label: "官方 PyPI 源",
	},
	{
		arg:   "HF_ENDPOINT",
		value: "https://hf-mirror.com",
		hosts: []string{"huggingface.co"},
		label: "HuggingFace（huggingface.co）",
	},
	{
		arg:   "APK_MIRROR",
		value: "https://mirrors.aliyun.com/alpine",
		hosts: []string{"dl-cdn.alpinelinux.org"},
		label: "Alpine 官方源 dl-cdn.alpinelinux.org",
	},
	{
		arg:   "SPACY_MODEL_URL",
		value: "https://hf-mirror.com/spacy/en_core_web_sm/resolve/main/en_core_web_sm-any-py3-none-any.whl",
		hosts: []string{"github.com/explosion/spacy-models"},
		label: "GitHub 上的 spaCy 模型源",
	},
}

func lookupKnownMirror(arg string) (knownMirror, bool) {
	for _, m := range knownMirrors {
		if m.arg == arg {
			return m, true
		}
	}
	return knownMirror{}, false
}

func scanLogNetwork(log string) (unset []string, matched map[string]bool, dockerHub, network bool) {
	matched = map[string]bool{}
	for line := range strings.Lines(log) {
		if name, ok := strings.CutPrefix(strings.TrimSpace(line), "构建参数 "); ok {
			if name, ok := strings.CutSuffix(name, unsetArg); ok && !slices.Contains(unset, name) {
				unset = append(unset, name)
			}
		}
		if !containsAny(line, networkErrors) {
			continue
		}
		network = true
		for _, m := range knownMirrors {
			if containsAny(line, m.hosts) {
				matched[m.arg] = true
			}
		}
		dockerHub = dockerHub || strings.Contains(line, "docker.io")
	}
	return unset, matched, dockerHub, network
}

func diagnoseBuild(log string, settings Settings) *BuildDiagnosis {
	if strings.TrimSpace(log) == "" {
		return nil
	}
	lower := strings.ToLower(log)
	var suggested []BuildArg
	addArg := func(name, value string) {
		if settings.Arg(name) != "" {
			return
		}
		for _, a := range suggested {
			if a.Name == name {
				return
			}
		}
		suggested = append(suggested, BuildArg{Name: name, Value: value})
	}

	unset, matched, dockerHub, network := scanLogNetwork(log)

	if strings.Contains(lower, "no space left on device") {
		return &BuildDiagnosis{
			Category:      "disk",
			Summary:       "服务器磁盘空间不足，可先清理构建缓存后重试。",
			CanPruneCache: true,
		}
	}
	if strings.Contains(lower, "exit code: 137") || strings.Contains(lower, "javascript heap out of memory") || strings.Contains(lower, "cannot allocate memory") {
		return &BuildDiagnosis{
			Category: "oom",
			Summary:  "构建过程内存不足（OOM），建议检查依赖体量或为服务器增加 Swap 空间。",
		}
	}

	var hints []string
	for _, m := range knownMirrors {
		if !matched[m.arg] {
			continue
		}
		addArg(m.arg, m.value)
		if v := settings.Arg(m.arg); v == "" {
			hints = append(hints, "连不上"+m.label+"，建议配置 "+m.arg+" = "+m.value+"。")
		} else if slices.Contains(unset, m.arg) {
			hints = append(hints, "构建器设置已配置 "+m.arg+" = "+v+"，点击“重新构建”即可生效。")
		} else {
			hints = append(hints, "已配置 "+m.arg+" = "+v+"，但仍在访问"+m.label+"，请检查 Dockerfile 是否声明了 ARG "+m.arg+"。")
		}
	}
	if network && !dockerHub {
		var knownSpecs, unknownArgs []string
		for _, name := range unset {
			if matched[name] || settings.Arg(name) != "" {
				continue
			}
			if m, ok := lookupKnownMirror(name); ok {
				knownSpecs = append(knownSpecs, m.arg+" = "+m.value)
				if len(matched) == 0 {
					addArg(m.arg, m.value)
				}
			} else {
				unknownArgs = append(unknownArgs, name)
			}
		}
		if len(knownSpecs) > 0 {
			hints = append(hints, "Dockerfile 还声明了未配置的构建参数，可按需设置："+strings.Join(knownSpecs, "；")+"。")
		}
		if len(unknownArgs) > 0 {
			hints = append(hints, "Dockerfile 还声明了未配置的构建参数："+strings.Join(unknownArgs, "、")+"，可在构建器设置中补充镜像源。")
		}
	}
	if dockerHub {
		hints = append(hints, "服务器无法拉取 Docker Hub 基础镜像，请为宿主机 Docker 配置镜像加速。")
	}

	if len(hints) > 0 {
		return &BuildDiagnosis{
			Category:      "mirror",
			Summary:       strings.Join(hints, "\n"),
			SuggestedArgs: suggested,
		}
	}
	return nil
}
