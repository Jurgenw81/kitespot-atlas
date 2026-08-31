# Kitespot Atlas

A live world map of 211 kitesurfing spots that an AI agent can operate alongside you.

**Live:** https://YOURNAME.github.io/kitespot-atlas/
**Demo:** https://youtu.be/YOURVIDEO

Every spot is scored in real time against *your* body weight and *your* kite
quiver. The same scoring engine, map camera, trip planner and session log are
exposed to an agent through [WebMCP](https://github.com/webmachinelearning/webmcp),
so the agent works inside the page you are looking at rather than describing it
back to you.

Open the site in ChatGPT's in-app browser (or Chrome 149+ with
`chrome://flags/#enable-webmcp-testing` enabled) and try:

> I'm 82kg riding a 9 and a 12. Find me somewhere with wind this weekend.

The rider profile updates, all 211 spots re-rank in front of you, the forecast
is scanned hour by hour, and the map flies to the answer.

## Why WebMCP

A server-side MCP server could answer questions about kitespots. It could not
know that you are currently zoomed into the Canaries, that you weigh 82kg and own
a 9 and a 12, or that three spots are already in your compare tray — because none
of that lives on a server. It lives in your tab.

That makes three things possible that were not before:

- **The agent inherits your context.** `get_map_state` returns the viewport, the
  visible spots with live wind, the active filters and the open spot. "Find me
  something good near here" works without you typing a single coordinate.
- **Answers are personal, not generic.** Every score and kite recommendation runs
  through your weight and quiver. `set_rider` writes to that state and the whole
  board visibly re-sorts. A server-side tool would have to ask your weight every
  session.
- **The agent's work outlives the conversation.** `add_to_trip`, `annotate_spot`
  and `watch_spot` leave real state in the app — notes on the map you can edit,
  and a watch that keeps polling and fires a browser notification tomorrow. The
  agent is not producing text *about* the app; it is operating the app.

## WebMCP implementation

Tools are registered directly against the app's own functions — the same ones the
UI buttons call. No DOM scraping, no duplicated data layer.

```js
document.modelContext.registerTool({
  name: "search_spots",
  description: "Search the spot catalogue and filter the live map to the matches — the user watches the board and markers update.",
  inputSchema: {
    type: "object",
    properties: {
      query:    { type: "string" },
      water:    { type: "string", enum: ["flat", "lagoon", "chop", "wave"] },
      month:    { type: "number", minimum: 1, maximum: 12 },
      minScore: { type: "number" }
    }
  },
  execute: async (input) => {
    setQuery(input.query);            // same function the search box calls
    filters.water = input.water;
    renderBoard(); paintMarkers();    // same repaint the UI uses
    const spots = ranked().slice(0, 8).map(spotBrief);
    return { content: [{ type: "text", text: `${spots.length} matches` }],
             structuredContent: { spots } };
  }
});
```

Registration lives in section 11b of `index.html` (`initWebMCP`). It is
feature-detected, runs after the app has already booted so a failure cannot break
the page, and is torn down through an `AbortSignal`.

### Tools

| Tool | What it does |
|---|---|
| `get_map_state` | Reads the user's viewport, visible spots, filters and rider profile |
| `search_spots` | Filters the live map and board |
| `focus_spot` | Flies the camera and opens the detail view |
| `get_conditions` | Live wind, gusts, direction, score and kite size for a spot |
| `find_window` | Scans 7 days of hourly forecast for contiguous rideable blocks |
| `compare_spots` | Stages spots in the compare tray |
| `set_rider` | Updates weight and quiver, re-scoring every spot |
| `watch_spot` | Stars a spot and sets an alert threshold that persists |
| `log_session` | Logs a ridden session, retraining the kite-sizing constant |
| `annotate_spot` | Writes a labelled note into the spot's detail panel |

Every tool call is announced in a provenance strip in the sidebar, so the user
can see what the agent did and undo it.

## Running locally

`index.html` is a single self-contained file with no build step.

```bash
python3 -m http.server 8000
```

WebMCP requires a **secure context**. `document.modelContext` is undefined over
plain HTTP, so `localhost` works for the app but the agent tools will only
register on an HTTPS origin. Test the deployed URL.

## Weather data

Conditions come from the [Open-Meteo](https://open-meteo.com) free API
(CC BY 4.0). Open-Meteo bills per *location*, not per HTTP request, so the app:

- fetches only spots in the current viewport, plus watched and open spots, capped at 40
- caches readings for 20 minutes and persists them, so a reload costs nothing
- backs off for 10 minutes on an HTTP 429 instead of retrying

`worker/` holds an optional Cloudflare Worker that proxies Open-Meteo behind a
shared 10-minute edge cache, so many concurrent visitors cost one upstream call.
To use it, deploy with `npx wrangler deploy` and set `WX_PROXY` at the top of the
script in `index.html`. Leaving `WX_PROXY = ''` calls Open-Meteo directly.

## Stack

Vanilla JS, no framework, no build. Leaflet for the map, Open-Meteo for weather,
WebMCP for the agent bridge, `localStorage` for persistence.

## License

MIT — see [LICENSE](LICENSE).
