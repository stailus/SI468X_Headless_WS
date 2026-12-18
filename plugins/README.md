# Plugins

A plugin adds something to the webserver without changing it: a button with a panel in the page,
a device the server drives, a link to another system. It is a folder in `plugins/`:

    plugins/<name>/plugin.json   what it is and its settings      (optional)
    plugins/<name>/server.js     runs in the webserver            (optional)
    plugins/<name>/client.js     its tile and panel in the page   (optional)
    plugins/<name>/public/       served as /plugins/<name>/...    (optional)

`<name>`: letters, digits, `-`, `_`. Nothing else of the folder is served.

## The example

`plugins/demo/` comes with the webserver: a plugin for everyone that shows what is tuned and
nothing more, about sixty commented lines. It is off until switched on in Setup → Plugins. Copy
the folder under another name to start a plugin of your own.

## Installing one

Put its folder into `plugins/` (unpack the archive there, or `git clone` it there) and restart
the webserver. It then shows in **Setup → Plugins**, where it is switched on or off and where
its settings are. Everything in `plugins/` except this README and `demo/` is ignored by the webserver's git,
so updating the webserver does not touch the plugins and the other way round.

To remove a plugin, delete its folder and restart. Its saved data is in `data/plugins/<name>/`.

## Rules for a plugin

- **It installs nothing.** No `npm install` in its folder. It may `require()` Node's own modules
  and the packages of the webserver (`express`, `ws`, `serialport`, ...), which Node finds in the
  webserver's `node_modules`.
- **It writes nothing into its own folder.** Settings come from Setup (`api.settings()`), files
  it has to keep go through `api.store`. The folder stays as it was downloaded.
- Its routes are under `/plugins/<name>/`.

## plugin.json

```json
{
  "title": "Antenna rotator",
  "version": "2.0",
  "description": "One line shown in Setup.",
  "author": "",
  "platforms": ["linux"],
  "access": "admin",
  "panel": "normal",
  "restart": false,
  "settings": [
    { "key": "host", "type": "text", "label": "Broker", "default": "192.168.1.2", "help": "shown under the field" },
    { "key": "port", "type": "number", "label": "Port", "default": 1883, "min": 1, "max": 65535 },
    { "key": "pass", "type": "password", "label": "Password" },
    { "key": "retain", "type": "checkbox", "label": "Retained messages", "default": true },
    { "key": "mode", "type": "select", "label": "Mode", "default": "a", "options": [{ "value": "a", "label": "A" }, "b"] }
  ]
}
```

- `platforms`: where it can run (`linux`, `win32`, `darwin`); left out: everywhere.
- `"enabled": false`: the plugin is off until someone switches it on in Setup (left out: on).
- `access`: who sees the plugin in the page: `admin` (logged in to Setup; the default) or `all`.
  This is about showing it; the plugin's own routes still guard themselves (`api.requireAdmin`).
- `panel`: `normal`, `wide` or `window` (see client.js below).
- `restart: true`: a change of settings needs a restart of the webserver. Otherwise the plugin
  gets the new settings at once through `api.onSettings`.
- A password is never sent back to the Setup page; an empty field on save keeps the saved one.

## server.js

```js
module.exports = api => {
  const cfg = api.settings()
  api.onSettings(s => { /* settings saved in Setup */ })
  api.app.get('/plugins/' + api.name + '/api/state', api.requireAdmin, (req, res) => res.json({ ok: true }))
}
```

| `api.` | |
|---|---|
| `name`, `dir`, `platform` | the plugin's name and folder, `process.platform` |
| `app`, `express` | the webserver's Express app |
| `requireAdmin` | middleware: 403 unless logged in to Setup |
| `isAdmin(req)` | the same as a test |
| `info(text)`, `warn(text)` | the webserver's log |
| `broadcast(msg)` | a JSON message to every open page (websocket) |
| `settings()` | the settings from Setup, with the defaults of plugin.json |
| `onSettings(fn)` | `fn(settings)` after a save in Setup |
| `store.read(file, default)`, `store.write(file, object)` | JSON files in `data/plugins/<name>/` |
| `tuner.state()` | what is tuned: `mode`, `fmFreq` (kHz), `fmPS`, `hdProgram`, `channel`, `ensemble`, `service`, `serviceName`, `services` |
| `tuner.scan()` | what the last DAB scan found: `[{ ch, channel, ensemble, ensembleId, services: [{ id, sid, name }] }]` |
| `tuner.locked()` | `true` while the admin has locked the receiver. `tuner.command()` is not held back by the lock (a plugin acts for the server), so a plugin that lets visitors tune must check this, or `isAdmin(req)`, itself |
| `tuner.command(msg)` | a command, as the page sends it (below) |
| `tuner.on(fn)` | `fn(msg)` for every message the webserver sends to the pages; returns a function that stops it |
| `audio.onPcm(fn)` | `fn(buffer)` with the decoded sound (`audio.format`: 48 kHz, stereo, 16 bit, little endian); returns a function that stops it |

Commands (`tuner.command`), checked exactly as when a page sends them:

| | |
|---|---|
| `{ type: 'setMode', mode: 'fm' }` | `'fm'` or `'dab'` |
| `{ type: 'setFmFreq', freq: 99800 }` | kHz, 87500 to 108000 |
| `{ type: 'startFmSeek', direction: 1 }` | `1` up, `-1` down |
| `{ type: 'setService', id: '3' }` | a service of the list (`tuner.state().services`) |
| `{ type: 'setTune', channel: 12 }` | a DAB channel by its index (`ch` of `tuner.scan()`); for a service of another multiplex send `setTune`, then about 3 s later `setService` with `id`, `sid` and `name` |
| `{ type: 'setHDProgram', program: 1 }` | HD Radio program, 0 = HD1 |

Messages (`tuner.on`) worth knowing: `mode`, `fmFreq`, `fmPS`, `fmRT`, `activeService`,
`dynamicLabel`, `hdProgram`. They are the ones the page itself gets; their `type` names them.

## client.js

Loaded by the main page for the visitors who may see the plugin (`access` in plugin.json: an
`admin` plugin's client.js is not even served to someone who is not logged in to Setup). It
registers the plugin with the page's plugin bar: the button next to the gear, which opens a side
panel with one tile for each plugin.

```js
Si468xPlugins.register('myplugin', {
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">...</svg>',
  label: 'Short name',                       // under the icon; left out: the title of plugin.json
  status: async () => ({ text: '30°', live: true }),   // the small line under the name (or just a string)
  mount(el, ctx) { el.innerHTML = '...' },   // a click on the tile: build the panel inside el
  unmount() { }                              // the panel is closed: stop timers
})
```

- `status()` is called when the bar opens and every 3 s while the tiles show; `live: true`
  marks the tile as active. Keep it to a word or two.
- `mount(el, ctx)`: `el` is empty and belongs to the plugin until `unmount()`; `ctx.close()`
  closes the panel.
- Where the panel opens is `panel` in plugin.json: `normal` (in the side panel, 300 px),
  `wide` (the side panel widens to 520 px) or `window` (a centred window up to 900 px, for
  something like a map or a wide table). On a phone the side panel takes the whole screen.

The page fires `admin:change` on `document` when someone logs in or out from the settings
panel; the bar then reloads its list by itself.
