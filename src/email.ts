const HTML_ENTITIES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
};

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}

export function renderContactEmail(enquiry: {
	name: string;
	email: string;
	projectType: string;
	message: string;
	submittedAt: string;
}): { html: string; text: string } {
	const details: Array<[string, string]> = [
		['Name', enquiry.name],
		['Email', enquiry.email],
		['Project type', enquiry.projectType],
		['Submitted at (UTC)', enquiry.submittedAt],
	];
	const text = [...details.map(([label, value]) => `${label}: ${value}`), '', 'Message:', enquiry.message].join('\n');
	const detailsHtml = details
		.map(
			([label, value]) => `
                <p style="margin:0 0 16px;">
                  <strong style="color:#5a554e;font-size:12px;letter-spacing:1px;text-transform:uppercase;">${label}</strong><br>
                  ${escapeHtml(value)}
                </p>`,
		)
		.join('');
	const messageHtml = escapeHtml(enquiry.message).replace(/\r\n|\r|\n/g, '<br>');
	const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>New project enquiry</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f1eb;">
    <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#f4f1eb">
      <tr>
        <td align="center" style="padding:24px 12px;">
          <!--[if mso]><table role="presentation" width="600" border="0" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
          <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;table-layout:fixed;">
            <tr>
              <td align="left" bgcolor="#12110f" style="padding:24px;background-color:#12110f;border-top:4px solid #e44532;color:#f4f1eb;font-family:Arial,Helvetica,sans-serif;">
                <p style="margin:0 0 14px;font-size:22px;font-weight:700;line-height:26px;">LOOP<span style="color:#e44532;">.</span></p>
                <h1 style="margin:0;font-size:28px;font-weight:600;line-height:34px;">New project enquiry</h1>
              </td>
            </tr>
            <tr>
              <td align="left" bgcolor="#fffcfa" style="padding:24px;background-color:#fffcfa;color:#1a1714;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:24px;word-wrap:break-word;overflow-wrap:anywhere;">${detailsHtml}
                <h2 style="margin:8px 0 10px;padding-top:16px;border-top:1px solid #ddd6cb;font-size:16px;line-height:24px;">Message</h2>
                <p style="margin:0;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:anywhere;">${messageHtml}</p>
              </td>
            </tr>
          </table>
          <!--[if mso]></td></tr></table><![endif]-->
        </td>
      </tr>
    </table>
  </body>
</html>`;
	return { html, text };
}
