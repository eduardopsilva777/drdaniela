/**
 * Indica se o código roda no Cloudflare Workers (OpenNext). O workerd
 * identifica-se em `navigator.userAgent`; no Node.js o valor é "Node.js/…".
 */
export function isCloudflareWorkers(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}
