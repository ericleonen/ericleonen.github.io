// /build.json: which commit the live site was built from. The admin editor
// polls it (cache-busted) to know when a commit has finished deploying.
export function GET() {
  return new Response(JSON.stringify({ sha: __BUILD_SHA__ }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
