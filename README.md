# Grid Watch

A live electricity dashboard for Great Britain and South Africa, built only on free public data. No keys, no paywall, no frameworks.

**Questions it answers:** What is powering the grid right now? What does power cost, and why? When are the cheap hours? How close is the system to its limits?

## How it stays current

| What | How often | Where it runs |
|---|---|---|
| Grid frequency | every minute | your browser, straight from Elexon |
| British generation, inertia, imbalance price, measured prices, national carbon | every 5 minutes | your browser, from Elexon and the Carbon Intensity API |
| Forecasts, solar, gas flows, costs, weather, tariffs, South Africa | about every 30 minutes | a scheduled GitHub Action |
| Energy podcast list | about every 6 hours | the same Action |

GitHub can start scheduled jobs late. If a source fails, the page keeps the last good data and the Data page says so. Eskom publishes hourly generation two or more days behind, so that part is never live.

## How it works

- `pipeline/` fetches, cleans and models the data. Python standard library only. Every cleaning rule that changes a row is counted and shown on the Data page.
- `build.py` runs the pipeline, checks the results and writes the site to `_site/`. The last good data travels with the published site, so nothing is committed on each run.
- `live.js` refreshes the British figures in the browser, using the same sums as the pipeline.
- `.github/workflows/update.yml` builds and publishes.

Run it yourself: `python build.py`, then `python -m http.server --directory _site` and open http://localhost:8000.

## The price forecast

`price = a + b × (demand − wind) + time-of-day shape + recent bias`, fitted on 28 days. In a two-year test the textbook 80% range caught only about 68% of prices, so the range shown is widened to match what actually happened.

## Limits

- Not for trading or financial decisions.
- South Africa has no public wholesale price yet, so the site shows Eskom's published Homeflex tariff. Rates and hours are typed in and change every 1 April.
- UK carbon price, subsidy levels and two NESO dataset IDs in `pipeline/config.json` need updating each April.
- Inertia and South African carbon intensity are estimates.

## Data and credits

Elexon Insights; NESO Data Portal; Carbon Intensity API (CC BY 4.0); Sheffield Solar PV_Live; National Gas; LCCC; Octopus Energy API; Eskom Data Portal and tariff booklet; [Open-Meteo](https://open-meteo.com/) weather data (CC BY 4.0, free for non-commercial use); podcast titles and links from [EnergyPod](https://energypod.io/feed). Each source keeps its own licence.
