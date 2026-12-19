// Who the browser says it is: the Chromium it's built on, said the way Chromium says it. Electron
// leaves out the client-hint headers and gives its full version, so it matches no known browser and
// some sites (Google's sign-in) turn it away.

// "Mozilla/5.0 (X11; Linux x86_64) … Chrome/150.0.7871.250 Safari/537.36" with Electron's and the app's
// own names taken out, and the version shortened as Chromium does
export const userAgent = ua => ua.replace(/(like Gecko\) ).*?(?=Chrome\/)/, '$1').replace(/ Electron\/\S+/, '').replace(/Chrome\/(\d+)\.\S+/, 'Chrome/$1.0.0.0');

// The brand list as Chromium makes it (components/embedder_support/user_agent_utils.cc): its own name
// and a made-up one that changes with the version. The same as navigator.userAgentData.brands.
export function brands(version) {
  const n = parseInt(version, 10), odd = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
  const list = [{ brand: `Not${odd[n % 11]}A${odd[(n + 1) % 11]}Brand`, version: ['8', '99', '24'][n % 3] }, { brand: 'Chromium', version: String(n) }];
  return n % 2 ? list.reverse() : list;
}
export const hints = version => ({ 'sec-ch-ua': brands(version).map(b => `"${b.brand}";v="${b.version}"`).join(', '), 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Linux"' });

// ['en-US', 'en'] for a computer set to en_US
export function languages(locale) { const l = (locale || 'en-US').replace('_', '-'), base = l.split('-')[0]; return [...new Set([l, base, 'en'])].join(','); }
