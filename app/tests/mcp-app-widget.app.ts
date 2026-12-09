import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

/**
 * The weather app's widget, as an MCP App is written with the spec's own SDK
 * (`@modelcontextprotocol/ext-apps`): it draws the forecast from the tool's `structuredContent`,
 * in the host's colors and type (`hostContext.styles.variables`), refreshes it by calling its own
 * server's app-only tool, asks for a message to be sent, and asks for a link to be opened.
 *
 * Bundled into the widget's page by mcp-app-widget-browser.test.tsx, which serves it from a real
 * MCP server.
 */

type Forecast = { city: string; temperature: number; sky: string };

const app = new App({ name: "weather-widget", version: "1.0.0" });

const root = document.getElementById("app") as HTMLElement;
const said = document.getElementById("said") as HTMLElement;

function draw(forecast: Forecast, refreshed = false) {
  root.dataset.city = forecast.city;
  (root.querySelector("[data-city]") as HTMLElement).textContent =
    forecast.city;
  (root.querySelector("[data-temperature]") as HTMLElement).textContent =
    `${forecast.temperature}°C`;
  (root.querySelector("[data-sky]") as HTMLElement).textContent =
    forecast.sky.charAt(0).toUpperCase() + forecast.sky.slice(1);
  if (refreshed) said.textContent = `Refreshed: ${forecast.temperature}°C`;
  root.hidden = false;
}

function applyContext() {
  const context = app.getHostContext();
  if (context?.theme) {
    applyDocumentTheme(context.theme);
    document.body.dataset.theme = context.theme;
  }
  if (context?.styles?.variables)
    applyHostStyleVariables(context.styles.variables);
}

app.ontoolresult = (result) => {
  const forecast = result.structuredContent as Forecast | undefined;
  if (forecast) draw(forecast);
};

app.onhostcontextchanged = () => applyContext();

document.getElementById("refresh")?.addEventListener("click", async () => {
  said.textContent = "Refreshing…";
  const city = root.dataset.city ?? "Lisbon";
  const result = await app.callServerTool({
    name: "refresh_forecast",
    arguments: { city },
  });
  if (result.isError) {
    const text = result.content?.[0];
    said.textContent = `Refused: ${text && "text" in text ? text.text : ""}`;
    return;
  }
  draw(result.structuredContent as Forecast, true);
});

document.getElementById("ask")?.addEventListener("click", async () => {
  await app.sendMessage({
    role: "user",
    content: [
      { type: "text", text: `What should I pack for ${root.dataset.city}?` },
    ],
  });
  said.textContent = "Message handed to the host";
});

document.getElementById("open")?.addEventListener("click", async () => {
  const answer = await app.openLink({
    url: "https://weather.example.com/lisbon",
  });
  said.textContent = answer.isError ? "Link not opened yet" : "Link opened";
});

await app.connect();
applyContext();
