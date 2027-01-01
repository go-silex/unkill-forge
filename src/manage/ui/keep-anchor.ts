// The anchor of the address a person asked for comes back with them. An invitation has no such address.
// The hash covers the exact script bytes.
export const keepAnchorScript = `if (location.hash)
  for (const link of document.querySelectorAll('a[href^="/login/"]')) {
    const url = new URL(link.href);
    url.searchParams.set('return', url.searchParams.get('return') + location.hash);
    link.href = url.href;
  }`
export const keepAnchorScriptSource = "'sha256-/Bokgjy2y+lVkBG+Oqn8b6plp1OfNDcmBOdHq/tkVoM='"
