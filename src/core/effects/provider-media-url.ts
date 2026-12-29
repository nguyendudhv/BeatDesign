const PRIVATE_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home.arpa',
];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_MEDIA_REDIRECTS = 3;

const isIpv4 = (hostname: string) => /^\d+\.\d+\.\d+\.\d+$/.test(hostname);

const isPublicIpv4 = (hostname: string) => {
  const [a, b, c] = hostname.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
};

/** Only global unicast (2000::/3) is public; 2001:db8::/32 is documentation. */
const isPublicIpv6 = (address: string) =>
  /^[23][0-9a-f]{3}:/.test(address) && !address.startsWith('2001:db8:');

const isPublicHostname = (rawHostname: string) => {
  const hostname = rawHostname.toLowerCase().replace(/\.$/, '');
  if (hostname.startsWith('[')) return isPublicIpv6(hostname.slice(1, -1));
  if (isIpv4(hostname)) return isPublicIpv4(hostname);
  return (
    hostname.includes('.') &&
    !PRIVATE_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  );
};

/**
 * Accepts a public HTTPS address on the default port with no sign-in in it.
 * Genway does not document its media host, so trust comes from where a URL was
 * recorded plus this check, never from a hardcoded host name.
 */
export const isTrustedMediaUrl = (value: string) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.port === '' &&
      !url.username &&
      !url.password &&
      isPublicHostname(url.hostname)
    );
  } catch {
    return false;
  }
};

/** Downloads trusted media, applying the same check to every redirect target. */
export async function fetchTrustedMedia(
  source: string,
  { timeoutMs }: { timeoutMs: number }
): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = source;
  for (let hop = 0; hop <= MAX_MEDIA_REDIRECTS; hop += 1) {
    if (!isTrustedMediaUrl(url)) {
      throw new Error('Media must come from a public HTTPS address');
    }
    const response = await fetch(url, { redirect: 'manual', signal });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) throw new Error('Media address redirected without a target');
    url = new URL(location, url).toString();
  }
  throw new Error('Media address redirected too many times');
}
