// Helpers shared by the regression tests for field entries, photos, consent
// and stories (the ent-*, sec-01 and sec-02 review tests). Not a test itself:
// the runner only picks up files named *.test.js.

const crypto = require('node:crypto');
const sharp = require('sharp');

module.exports = function entriesHelpers({ client, signIn, sql, base }) {
  /** A field worker's phone: signs in to the app and talks to its API. */
  async function phone(email = 'field.demo@example.org') {
    const c = client();
    await signIn(c, email, { next: '/app/' });
    const api = (method, path, body, type = 'application/json') =>
      c.send(method, path, { headers: { 'x-requested-with': 'srca-app', 'content-type': type }, body: body && type === 'application/json' ? JSON.stringify(body) : body });
    const boot = JSON.parse((await api('GET', '/app/api/bootstrap')).text);
    const project = boot.projects.find((p) => p.type === 'project');
    let serial = 0;
    /**
     * Records an entry. `people` is [{ name, consent: true|false|ISO time, child, guardian }].
     * Returns { id, date, people: [{ id, name }], status } (status = the API's answer).
     */
    async function entry({ type = 'visit', people = [], note = 'Regression test entry', peopleServed = 12, expectedPhotos = 0 } = {}) {
      const id = crypto.randomUUID();
      serial += 1;
      // A different date each time, so test entries are not flagged as duplicates of each other.
      const date = new Date(Date.now() - (serial + 3) * 86400000).toISOString().slice(0, 10);
      const list = people.map((p) => ({
        id: crypto.randomUUID(),
        name: p.name,
        is_child: Boolean(p.child),
        guardian_name: p.guardian || null,
        consent_given_at: p.consent === true ? new Date(Date.now() - 60000).toISOString() : p.consent || null,
      }));
      const res = await api('PUT', `/app/api/entries/${id}`, {
        project_id: project.id, entry_type: type, entry_date: date, note, recorded_at: new Date().toISOString(), expected_photos: expectedPhotos,
        ...(type === 'story' ? {} : { people_served: peopleServed }),
        people: list,
      });
      // Not what these tests are about: clear any "possible duplicate" flag.
      await sql('update field.field_entry set possible_duplicate_of_id = null where id = ?', [id]);
      return { id, date, people: list.map((p) => ({ id: p.id, name: p.name })), status: res.status, answer: res.text };
    }
    /** Uploads one photo. `people` = person ids in it; `none` = the worker chose "No identifiable people". */
    async function photo(entryId, { people = [], none = false, color = '#7799aa' } = {}) {
      const id = crypto.randomUUID();
      const jpeg = await sharp({ create: { width: 60, height: 40, channels: 3, background: color } }).jpeg().toBuffer();
      const res = await api('PUT', `/app/api/photos/${id}?entry=${entryId}&people=${people.join(',')}${none ? '&none=1' : ''}`, jpeg, 'image/jpeg');
      return { id, status: res.status, answer: res.text };
    }
    return { client: c, api, project, entry, photo };
  }

  /** Signs a staff member in to the admin site. */
  async function staff(email) {
    const c = client();
    await signIn(c, email);
    return c;
  }

  /** The hidden fields of the form on `pageUrl` that posts to `action` (form token, one-time token, version ...). */
  async function formFields(who, pageUrl, action) {
    const html = (await who.get(pageUrl)).text;
    const at = html.indexOf(`action="${action}"`);
    const piece = at < 0 ? html : html.slice(html.lastIndexOf('<form', at), html.indexOf('</form>', at));
    const fields = {};
    for (const m of piece.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) fields[m[1]] = m[2].replace(/&amp;/g, '&');
    if (!fields._csrf) fields._csrf = (html.match(/name="_csrf" value="([^"]*)"/) || [])[1];
    return fields;
  }

  /** Posts the form on `pageUrl` that goes to `action`, with its hidden fields plus `values`. */
  async function submitForm(who, pageUrl, action, values = {}) {
    return who.post(action, { ...(await formFields(who, pageUrl, action)), ...values });
  }

  /** The page a person lands on after a POST (where the message is shown). */
  const landing = async (who, res) => (res.location ? (await who.get(res.location)).text : res.text);

  /** What an anonymous visitor gets for a photo: 200 when public, 404 when not. */
  const photoStatus = async (id) => (await fetch(`${base}/media/${id}/400`)).status;

  /** Approves an entry through the review page. */
  async function approve(who, entryId) {
    const page = `/admin/entries/${entryId}`;
    return submitForm(who, page, `${page}/approve`);
  }

  const entryStatus = async (id) => (await sql('select rs.code from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where e.id = ?', [id]))[0].code;

  return { phone, staff, formFields, submitForm, landing, photoStatus, approve, entryStatus };
};
