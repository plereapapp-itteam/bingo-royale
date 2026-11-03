// BINGO ROYALE — frontend configuration
//
// serverUrl: where the multiplayer backend (Cloudflare Worker) lives.
//
//   • Leave it EMPTY ("") when the Worker also serves this frontend
//     (e.g. https://bingo-royale.<your-subdomain>.workers.dev) — same origin is used.
//
//   • When the frontend is hosted on Cloudflare Pages, put your Worker URL here, e.g.
//       serverUrl: "https://bingo-royale.your-subdomain.workers.dev"
//
window.BINGO_CONFIG = {
  serverUrl: "https://bingo-royale.pages.dev/"
};
