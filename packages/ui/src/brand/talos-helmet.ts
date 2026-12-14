// The TALOS product mark is separate from the Doug assistant avatar.
const glass =
  '<defs><filter id="dbff" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.4"/></filter><filter id="dbfg" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9"/></filter><radialGradient id="dbfb" gradientUnits="userSpaceOnUse" cx="38" cy="22" r="62"><stop offset="0" stop-color="#fff" stop-opacity="0.32"/><stop offset=".5" stop-color="#fff" stop-opacity=".06"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient><linearGradient id="dbfc" gradientUnits="userSpaceOnUse" x1="18" y1="10" x2="102" y2="112"><stop offset="0" stop-color="#fff" stop-opacity="0.98"/><stop offset=".28" stop-color="#fff" stop-opacity=".2"/><stop offset=".62" stop-color="#fff" stop-opacity=".04"/><stop offset="1" stop-color="#fff" stop-opacity="0.6"/></linearGradient></defs><defs><linearGradient id="dbfka" gradientUnits="userSpaceOnUse" x1="30" y1="8" x2="92" y2="116"><stop offset="0" stop-color="#e4a051"/><stop offset=".4" stop-color="#D97706"/><stop offset="1" stop-color="#824704"/></linearGradient><linearGradient id="dbfkk" gradientUnits="userSpaceOnUse" x1="28" y1="22" x2="98" y2="112"><stop offset="0" stop-color="#f0c99b" stop-opacity="0"/><stop offset=".52" stop-color="#f0c99b" stop-opacity="0"/><stop offset="1" stop-color="#f0c99b" stop-opacity="0.72"/></linearGradient><clipPath id="dbfkd"><path d="M38 10H82C101 10 110 19 110 38V82C110 101 101 110 82 110H38C19 110 10 101 10 82V38C10 19 19 10 38 10Z"/></clipPath></defs><path d="M38 10H82C101 10 110 19 110 38V82C110 101 101 110 82 110H38C19 110 10 101 10 82V38C10 19 19 10 38 10Z" fill="url(#dbfka)"/><g clip-path="url(#dbfkd)"><path d="M38 10H82C101 10 110 19 110 38V82C110 101 101 110 82 110H38C19 110 10 101 10 82V38C10 19 19 10 38 10Z" fill="url(#dbfb)"/><path d="M38 10H82C101 10 110 19 110 38V82C110 101 101 110 82 110H38C19 110 10 101 10 82V38C10 19 19 10 38 10Z" fill="none" stroke="url(#dbfkk)" stroke-width="13" filter="url(#dbff)"/><path d="M38 10H82C101 10 110 19 110 38V82C110 101 101 110 82 110H38C19 110 10 101 10 82V38C10 19 19 10 38 10Z" fill="none" stroke="url(#dbfc)" stroke-width="3.4"/></g><g clip-path="url(#dbfkd)"><path d="M38 10H82C101 10 110 19 110 38V82C110 101 101 110 82 110H38C19 110 10 101 10 82V38C10 19 19 10 38 10Z" fill="none" stroke="url(#dbfc)" stroke-width="3.4"/></g>';
const helmet =
  '<defs><linearGradient id="talos-obsidian" x2=".45" y2="1"><stop stop-color="#423834"/><stop offset=".46" stop-color="#171519"/><stop offset="1" stop-color="#30231b"/></linearGradient></defs><path d="M37 36Q41 31 48 31H62L69 37H79Q86 37 91 44L98 53V74Q98 80 93 84L82 94H42Q36 94 32 90L23 80V58Q23 52 28 46Z" fill="url(#talos-obsidian)" stroke="#e8b984" stroke-opacity=".65" stroke-width="1.2"/><path d="M31 53l10-12q3-4 9-4h10" fill="none" stroke="#fff2d1" stroke-opacity=".46" stroke-width="1.2" stroke-linecap="round"/><rect x="32" y="50" width="57" height="30" rx="9" fill="#110e12" stroke="#806047" stroke-width=".9"/><path d="M46 89h31l8-6" fill="none" stroke="#dd9a5a" stroke-opacity=".52" stroke-width="1.5" stroke-linecap="round"/>';

export const HELMET_EYES = [48, 73] as const;
export const HELMET_EYE_Y = 64;
export const HELMET_EYE_WIDTH = 10.5;
export const HELMET_EYE_HEIGHT = 17;
export const HELMET_EYE_COLOR = "#fff0d6";

export const TALOS_HELMET_SVG = (withEyes = true) => {
  const eyes = withEyes
    ? HELMET_EYES.map(
        (x) =>
          `<rect x="${x - HELMET_EYE_WIDTH / 2}" y="${HELMET_EYE_Y - HELMET_EYE_HEIGHT / 2}" width="${HELMET_EYE_WIDTH}" height="${HELMET_EYE_HEIGHT}" rx="4" fill="${HELMET_EYE_COLOR}"/>`,
      ).join("")
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="TALOS"><title>TALOS</title>${glass}${helmet}${eyes}</svg>`;
};

export const TALOS_HELMET_URL = `data:image/svg+xml;utf8,${encodeURIComponent(TALOS_HELMET_SVG())}`;
export const TALOS_HELMET_SHELL_URL = `data:image/svg+xml;utf8,${encodeURIComponent(TALOS_HELMET_SVG(false))}`;
