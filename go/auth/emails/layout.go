// Package emails holds what is sent. Each Render function returns the HTML; Text is what every
// mail also carries. Nothing a stranger typed goes in: your server would be sending their words.
package emails

import "html"

func button(label, url string) string {
	return `<p style="margin:24px 0"><a href="` + html.EscapeString(url) + `" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1a1a1a;color:#ffffff;text-decoration:none">` + label + `</a></p>`
}

func small(text string) string {
	return `<p style="color:#666666">` + text + `</p>`
}

func layout(body string) string {
	return `<!doctype html>
<html lang="en">
<body style="margin:0;padding:32px 16px;background:#ffffff;color:#1a1a1a;font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif">
<div style="max-width:480px;margin:0 auto">
` + body + `
</div>
</body>
</html>`
}
