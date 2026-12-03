# tabs

Changes the **`sheet-tabs`** mod (the tab bar of Herdr's own layout since 0.1.19) of Herdr 0.1.20. Clone it as
`my-tabs`.

## What it does

A tab whose panes are all Markdown panes shows the file icon of the mod (`mods/potion/file-markdown.svg`)
and is called "Markdown" while it has no name of its own. Nothing else changes: the tab bar opens nothing for the
Markdown mod. The `cmd-m` and `cmd-shift-m` keys come with the plugin itself (`../../keys.json`, merged by
`../../install.sh`).

## Apply

```sh
herdr-app do mod.clone '{"name":"sheet-tabs","as":"my-tabs"}'
patch -p1 -d ~/.config/herdr-app/mods/my-tabs < tabs.patch
```

Run it from this folder, then point the layout's tab bar at `my-tabs` (see [`../README.md`](../README.md)). A
`my-tabs` cloned from the older `tabs` mod for an earlier Herdr has to be renamed or removed first.

The `+` button of the same mod is changed by [`../new-menu`](../new-menu/), a separate patch that applies to
the same clone in either order.
