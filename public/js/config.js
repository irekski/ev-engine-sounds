// Site configuration. Edit, then redeploy.
//
// CF_BEACON_TOKEN: the Cloudflare Web Analytics "site token" for this site.
//   Leave it as '' (empty) and NO analytics code is loaded and nothing is counted.
//   To turn visit counts on (anonymous, by country, no cookies):
//     1. Cloudflare dashboard > Analytics & Logs > Web Analytics > Add a site
//        (use the site's hostname, e.g. the final domain or *.workers.dev name).
//     2. Copy the token from the snippet it shows (data-cf-beacon='{"token": "THIS PART"}').
//     3. Paste it below and redeploy. See README, "Visit counts".
export const CF_BEACON_TOKEN = '';
