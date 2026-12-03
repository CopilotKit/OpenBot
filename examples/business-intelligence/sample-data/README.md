# Sample RevOps data for the Business Intelligence Bot

> **SAMPLE DATA. Everything here is fictional.** Acme Identity is a made-up software company that
> sells identity-security products. Every account, company and sales rep in these files was invented
> by `generate.ts`; any resemblance to a real company or person is a coincidence. Nothing here
> comes from a real CRM.

This is the data behind the Business Intelligence Bot demo. A person asks the Bot a question like
"What were bookings by region last quarter, and what changed?", and the Bot answers by querying this
data through a read-only MCP connector, then drawing the answer.

The demo's today is **2 December 2026**, so "last quarter" is **Q3 2026** (1 July to 30 September).

## What's here

| File | What it is |
| --- | --- |
| `data/accounts.csv` | 704 accounts (customers and prospects) |
| `data/opportunities.csv` | 2,646 opportunities: every deal, open, won and lost |
| `data/quarterly_targets.csv` | Bookings target per region per quarter, 2025-Q1 to 2026-Q4 |
| `generate.ts` | Writes the three CSVs. Seeded, so every run writes the same bytes |
| `build-db.py` | Loads the CSVs into `revops.duckdb`, with a description on every table and column |
| `hardening.sql` | Locks the database down for a model's SQL (run on every connection) |
| `serve.sh` | Builds the database if needed and serves it over MCP |
| `live-check.ts` | Checks a running server over MCP, the way OpenBot sees it |
| `sample-data.test.ts` | Checks the CSVs and every figure in [Expected answers](#expected-answers) |

## Where it comes from

`generate.ts` draws every number from one seeded generator (seed `acme-identity-revops-v1`) and
never reads the clock, so the CSVs are the same on every machine. To write them again:

```sh
bun examples/business-intelligence/sample-data/generate.ts
```

The data runs from 1 January 2025 to 30 November 2026. Deals look like a real sales team's:
enterprise deals are larger and take longer (90 to 180 days from created to closed; mid-market 45
to 120, SMB 30 to 75), about 26 to 30% of closed deals are won, Q4 is the biggest quarter, and deals
crowd into the last weeks of a quarter. Open deals are the current pipeline, expected to close from
December 2026 on.

It also carries a story, which `generate.ts` checks every time it runs:

- Q3 2026 bookings are up about 10% on Q2 2026, and about 26% on Q3 2025.
- **EMEA** is up about 40%, because of two large Privileged Access deals with enterprise accounts.
- **North America** is down about 5%, because two large enterprise deals forecast for September
  slipped into December and are still open. `original_close_date` shows the slip.
- **APAC** is about flat, and **LATAM** is small but up about 12%.

`sample-data.test.ts` runs in CI with the rest of the repository's tests (`bun test` from the root
finds it). It checks that `generate.ts` still writes these exact CSVs, and recomputes every figure
below from the CSVs, without DuckDB.

## Tables

`build-db.py` writes these into `revops.duckdb`, and puts each description below into the
database as a comment, so a Bot calling `list_tables` or `list_columns` reads what the data means.
Every table's comment starts with "SAMPLE DATA".

Bookings are **annual contract value (ACV) in US dollars**. A deal is booked when its `status` is
`Won`, on its `close_date`. Quarters are calendar quarters.

### `opportunities`

Every deal, one row each.

| Column | Meaning |
| --- | --- |
| `opportunity_id` | `OPP-00001` and on, in the order deals were created |
| `account_id`, `account_name` | The account the deal is with |
| `region` | `North America`, `EMEA`, `APAC` or `LATAM` |
| `segment` | `Enterprise`, `Mid-Market` or `SMB` |
| `product` | `Privileged Access`, `Endpoint Privilege`, `Secure Remote Access` or `Identity Threat Detection` |
| `deal_type` | `New`, `Expansion` or `Renewal` |
| `owner` | The sales rep who owns the deal |
| `created_date` | When the opportunity was created |
| `close_date` | When a won or lost deal closed; when an open deal is now expected to close |
| `original_close_date` | The close date first forecast. Earlier than `close_date` when the deal slipped |
| `stage` | `Discovery`, `Qualification`, `Proposal`, `Negotiation` (open), `Closed Won`, `Closed Lost` |
| `status` | `Open`, `Won` or `Lost`. Only `Won` counts as booked |
| `amount_usd` | Annual contract value in US dollars, whole dollars |

### `accounts`

One row per account: `account_id`, `account_name`, `region`, `country`, `segment`, `industry`,
`employee_count`. Join to `opportunities` on `account_id`.

### `quarterly_targets`

`region`, `quarter` (as `2026-Q3`) and `bookings_target_usd`, the region's bookings target for the
quarter in US dollars of ACV.

### `bookings` (a view)

The won deals: `opportunities` where `status = 'Won'`, with the opportunity's columns (less
`original_close_date`, `stage` and `status`) and two more, `booking_quarter` (as `2026-Q3`) and
`booking_month` (the first day of the month, as `2026-07-01`). The Bot's bookings questions are
sums over this view.

## Serve it

You need [uv](https://docs.astral.sh/uv/). Then:

```sh
bash examples/business-intelligence/sample-data/serve.sh
```

It builds `revops.duckdb` if it is missing or older than the CSVs (`uv run --no-project --with
duckdb==1.5.6 build-db.py`), then runs [MotherDuck's open-source DuckDB MCP
server](https://github.com/motherduckdb/mcp-server-motherduck), `mcp-server-motherduck` 1.1.1, over
Streamable HTTP:

```text
MCP URL: http://127.0.0.1:8765/mcp
```

`PORT` changes the port. Every version is pinned, and `uv` takes nothing published after
18 November 2026.

The server is read-only: it runs without `--read-write`, opens the file read-only, and marks all
four of its tools (`execute_query`, `list_databases`, `list_tables`, `list_columns`) with
`readOnlyHint: true`. `hardening.sql`, from DuckDB's
[Securing DuckDB](https://duckdb.org/docs/stable/operations_manual/securing_duckdb/overview) guide,
runs on every connection: no other files, URLs or databases, no extensions, and limits on threads
and memory. DuckDB refuses a query that tries to turn file and network access back on.

## Add it to OpenBot

1. Start the server as above.
2. In OpenBot, open **Connections → Add custom MCP** (or, as an admin, **Admin → Apps → Add custom
   MCP**) and give it the MCP URL. OpenBot lists the four tools.
3. Give the app to the Bot.

Because every tool says it only reads, the Bot can query without asking for approval.

OpenBot only adds an https address that isn't on a private network
([docs/plugins/mcp-by-url.md](../../../docs/plugins/mcp-by-url.md)). To add
`http://127.0.0.1:8765/mcp` to an OpenBot you are developing on this machine, start that OpenBot
with `OPENBOT_ALLOW_LOOPBACK_MCP=1`. Anywhere else, put the server behind an https address and add
that.

To check a running server the way OpenBot sees it:

```sh
bun examples/business-intelligence/sample-data/live-check.ts http://127.0.0.1:8765/mcp
```

## Expected answers

These are the answers to check the Bot against. Each is in whole US dollars of annual contract
value, counting won deals by the quarter or month of their `close_date`. `sample-data.test.ts`
recomputes every figure from the CSVs.

### Bookings by region, Q3 2026, and what changed from Q2 2026

<!-- expected:bookings-by-region -->
| Region | Q3 2026 | Q2 2026 | Change | Change % |
| --- | ---: | ---: | ---: | ---: |
| North America | $4,040,200 | $4,250,100 | -$209,900 | -4.9% |
| EMEA | $3,675,000 | $2,620,000 | +$1,055,000 | +40.3% |
| APAC | $1,660,000 | $1,679,800 | -$19,800 | -1.2% |
| LATAM | $839,900 | $750,000 | +$89,900 | +12.0% |
| **Total** | **$10,215,100** | **$9,299,900** | **+$915,200** | **+9.8%** |

A query that answers it:

```sql
SELECT region,
       sum(amount_usd) FILTER (WHERE booking_quarter = '2026-Q3') AS q3_2026,
       sum(amount_usd) FILTER (WHERE booking_quarter = '2026-Q2') AS q2_2026
FROM bookings
GROUP BY region;
```

### Headline

Q3 2026 bookings were **$10,215,100**: up $915,200 (9.8%) on Q2 2026, and up $2,095,700 (25.8%)
on Q3 2025.

<!-- expected:headline -->
| Compared with | Bookings then | Q3 2026 | Change | Change % |
| --- | ---: | ---: | ---: | ---: |
| Q2 2026 | $9,299,900 | $10,215,100 | +$915,200 | +9.8% |
| Q3 2025 | $8,119,400 | $10,215,100 | +$2,095,700 | +25.8% |

### What changed: the deals behind it

EMEA's rise is mostly two Privileged Access deals with enterprise accounts, the two largest deals
won in the quarter ($1,015,000 together). North America would have been up instead of down had two
enterprise deals forecast for late September closed on time ($1,080,000 together). Both slipped to
December and are still open, in Negotiation.

<!-- expected:story-deals -->
| Opportunity | Account | Region | Status | Amount | Original close | Close |
| --- | --- | --- | --- | ---: | --- | --- |
| OPP-01712 | Halvoren Bank | EMEA | Won | $560,000 | 2026-08-27 | 2026-08-27 |
| OPP-01808 | Vaskeline Energie | EMEA | Won | $455,000 | 2026-09-29 | 2026-09-29 |
| OPP-01849 | Tarrowmere Health | North America | Open | $610,000 | 2026-09-25 | 2026-12-18 |
| OPP-01936 | Brevandor Insurance Group | North America | Open | $470,000 | 2026-09-30 | 2026-12-11 |

### Follow-up: Q3 2026 bookings by month

<!-- expected:bookings-by-month -->
| Month | Bookings | Deals won |
| --- | ---: | ---: |
| July 2026 | $2,125,700 | 22 |
| August 2026 | $3,676,600 | 27 |
| September 2026 | $4,412,800 | 44 |
| **Total** | **$10,215,100** | **93** |

### Follow-up: EMEA only, Q3 2026, by product

<!-- expected:emea-by-product -->
| Product | Bookings | Deals won |
| --- | ---: | ---: |
| Privileged Access | $1,766,300 | 11 |
| Endpoint Privilege | $1,096,500 | 8 |
| Secure Remote Access | $459,900 | 4 |
| Identity Threat Detection | $352,300 | 2 |
| **Total** | **$3,675,000** | **25** |

### Follow-up: win rate, Q3 2026

Won deals over won and lost deals, counted by number of deals, for deals that closed in the
quarter. Open deals don't count.

<!-- expected:win-rate -->
| Quarter | Won | Lost | Win rate |
| --- | ---: | ---: | ---: |
| Q3 2026 | 93 | 232 | 28.6% |
