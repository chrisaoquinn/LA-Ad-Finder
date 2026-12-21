# Local Ad Finder

Finds local businesses that pay for Facebook and Instagram ads, using the public Meta Ad Library.

## Put it on GitHub (Mac)

1. Unzip the file and open the `la-ad-finder` folder.
2. Press **Cmd + Shift + .** (period). The hidden `.actor` folder shows up.
3. On GitHub, make a new repo. Click **uploading an existing file**.
4. Press **Cmd + A** in the folder and drag everything in. Drag what is *inside* the folder, not the folder itself.
5. Check that `.actor/actor.json` is in the list. Click **Commit changes**.

**`.actor` still missing?** In your repo click **Add file > Create new file**. Type `.actor/actor.json` as the name (the `/` makes the folder). Paste this and commit:

```json
{
    "actorSpecification": 1,
    "name": "la-ad-finder",
    "title": "Local Ad Finder - Facebook & Instagram Ad Library",
    "description": "Finds local businesses that pay for Facebook and Instagram ads.",
    "version": "1.0",
    "buildTag": "latest",
    "minMemoryMbytes": 1024,
    "maxMemoryMbytes": 8192,
    "defaultMemoryMbytes": 2048,
    "dockerfile": "../Dockerfile",
    "readme": "../README.md",
    "input": "../schemas/input_schema.json",
    "output": "../schemas/output_schema.json",
    "storages": { "dataset": "../schemas/dataset_schema.json" }
}
```

## Run it on Apify

1. In Apify go to **My Actors > Develop new > Connect Git > GitHub** and pick your repo.
2. Click **Build** if it does not start by itself.
3. Type your search terms and click **Start**.
4. Open the **Output** tab and export to Excel or CSV.

## Settings

| Setting | What it does |
| --- | --- |
| Search terms | `coffee shop`, `car detailing`... one or many |
| Locations | Words the ad must match. Add `Santa Monica`, `Pasadena`... to find more |
| Posted within the last X days | `30` = last month, `0` = any age |
| Posted at least X days ago | Finds ads that have been running a while |
| Max ads per account | Nike has 5 ads, you set 2, you get 2. `0` = no limit |
| Max ads per search term | When to stop |
| Remove unrelated ads | Drops ads that do not contain your search words |
| Look up Instagram account | Gets the handle. Turn off for faster runs |

## Good to know

- Meta does not share the target city of normal US ads. This tool finds ads that **mention** your location.
- Ads that open a lead form, Messenger or WhatsApp have no website. See the `landingPageType` column.
- If every search fails, set the proxy to **Residential / United States**.
