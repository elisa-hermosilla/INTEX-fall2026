# Toast UI Editor (vendored)

The visual editor used for long text fields in the admin site (`public/js/admin-editor.js`).

- Version 3.2.2, MIT license, by NHN Cloud.
- Files are the official prebuilt browser bundle, copied unchanged from
  `https://uicdn.toast.com/editor/3.2.2/toastui-editor-all.min.js` and
  `https://uicdn.toast.com/editor/3.2.2/toastui-editor.min.css`.
- Served from our own server (no CDN at run time, no build step). The npm
  package is not used because it does not include a ready-to-load browser file.
- Loaded only on admin editing pages, never on the public site or the field app.

To update: download the same two files for the new version and replace them.
