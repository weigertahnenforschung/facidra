# Facidra

Facidra is a browser-based family-tree application. It consists of static HTML pages, with account-scoped family trees stored in Supabase. IndexedDB is only a temporary offline cache and outbox for edits that have not yet reached the cloud.

## Pages

- `index.html` - public platform homepage (Build, Explore, Experience, Preserve)
- `designs.html` - original public family-tree design landing page
- `historical-view.html` - public historical reconstruction gallery and 3D viewer
- `registration.html` - account creation
- `login.html` - sign-in
- `main.html` - family-tree collection
- `tree.html` - family-tree editor, photo archive, and design tools
- `design-checkout.html` - saved-design preview and download flow
- `design-styles.json` - prompts used for generated design styles

## Run locally

This repository has no package manifest or build step. Serve the repository root over HTTP:

```sh
python3 -m http.server 4173
```

Then open `http://localhost:4173/`. Open `index.html` for the platform homepage, `designs.html` for the original design showcase, or `main.html` for the tree collection.

Authentication and cloud features require the external configuration service declared in the HTML files:

```text
https://facidra-image-grouping.onrender.com/api/config
```

That endpoint must return a JSON object containing `supabase_url` and `supabase_publishable_key`. The public publishable key is loaded by the browser; service-role credentials must remain on the server and must not be added to these HTML files.

## Supabase setup

In a Supabase project, open the SQL Editor and run the setup scripts from this repository:

1. Run `supabase_setup.sql` to create `family_trees`, user profiles, row-level security policies, and the profile-sync trigger.
2. Run `supabase-designs.sql` to create `family_tree_designs`, its policies, and the private `family-tree-designs` Storage bucket.

`supabase-schema.sql` contains the baseline `family_trees` table and policies only. It is useful for a cloud-storage-only setup, but you do not need to run it when `supabase_setup.sql` has already created the table.

The configured Supabase project should use the following browser-facing services:

- Supabase Auth for the sign-in and registration pages
- The `family_trees` table for cloud tree records
- The `family_tree_designs` table and `family-tree-designs` bucket for saved PNG/JPEG designs

Sign-in, saved trees, saved designs, and the photo archive expect the RLS policies in the SQL scripts. The active tree can continue to be edited while temporarily offline; pending changes sync when the connection resumes, and stale snapshots do not overwrite newer server records. New design generation jobs and paid exports are queued and processed server-side. The editor displays an automatically saved design when ready.

## Data and assets

- `image_assets/` contains repository image assets
- `facidra-icon.png` is used as the site and header icon
- `design-styles.json` contains the style prompts for server-side or external design generation
- Generated and uploaded design data is not stored in this repository