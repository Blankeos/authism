export const button = (label: string, url: string) =>
  `<p style="margin:24px 0"><a href="${url}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1a1a1a;color:#ffffff;text-decoration:none">${label}</a></p>`

export const layout = (body: string) => `<!doctype html>
<html lang="en">
<body style="margin:0;padding:32px 16px;background:#ffffff;color:#1a1a1a;font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif">
<div style="max-width:480px;margin:0 auto">
${body}
</div>
</body>
</html>`
