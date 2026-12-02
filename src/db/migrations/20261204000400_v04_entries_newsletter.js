// Version 0.4, Phase 8: field entries, stories, consent and the Donor
// Newsletter (findings ENT-01 to ENT-11, LOAD-14, and the story part of PUB-06).
//
// 1. PHOTO CONSENT RULE (ENT-04). Read this before changing report.v_publishable_photo.
//
//    Before, a photo with nobody linked to it counted as "no identifiable
//    people" and was public as soon as its entry was approved, even when the
//    entry had people recorded WITHOUT consent. Nothing said whether the
//    worker had really chosen "No identifiable people" for that photo or had
//    simply not said who was in it.
//
//    core.photo.no_people records that choice. The rule is now:
//
//      A photo may appear publicly when ALL of these hold:
//        a. it is uploaded, not hidden, and not waiting for review (SEC-02);
//        b. it is a staff upload, or its field entry is approved;
//        c. nobody linked to it (field.photo_person) lacks consent;
//        d. if it comes from a field entry and NOBODY is linked to it, then
//           either the worker chose "No identifiable people" for it
//           (no_people = true), or nobody recorded on its entry lacks consent.
//           In other words: when we do not know who is in a photo, it is
//           treated as possibly showing anyone recorded on that entry.
//
//      A person "lacks consent" when no consent time is recorded, the consent
//      time is in the future (a phone with a wrong clock, or made-up data;
//      it starts to count once that time has passed), consent was withdrawn,
//      or the person is a child with no guardian named.
//
//    Effect on photos that exist today: only (d) is new, so a photo can only
//    LEAVE the public site, and only when it has nobody linked and its entry
//    has a person without consent. In the demo data no photo is in that
//    position (tests/regressions/ent-04-consent.test.js proves it against
//    the seeded data, and proves the new rule on fresh entries).
//
//    report.v_public_story gets the same definition of "lacks consent" (the
//    future-time part is new there).
//
// 2. field.field_entry.edited_after_approval_at / _by (ENT-03): an approved
//    entry that is edited stays approved, but the screen now says who edited
//    it afterwards and when, beside "Reviewed by".
//
// 3. Donor Newsletter sending (ENT-09, LOAD-14): a "sending" status, who
//    started the send and when it finished, a heartbeat so an interrupted
//    send can be noticed and continued, and crm.email_message.donor_update_id
//    so there is one queued row per subscriber per newsletter.
//    cms.donor_update.updated_at lets the editor notice that someone else
//    saved the draft in the meantime (Phase 5, stale forms).
//
// 4. cms.story_slug_history (PUB-06): when a story's web address name
//    changes, the old one is remembered so old links can be redirected. A
//    trigger fills it, so no code path can forget.

// "This person lacks consent", for alias pe of field.entry_person.
const LACKS_CONSENT = `(pe.consent_given_at IS NULL
               OR pe.consent_given_at > now()
               OR pe.withdrawn_at IS NOT NULL
               OR (pe.is_child AND pe.guardian_name IS NULL))`;
// The definition before this migration (no future-time check).
const LACKS_CONSENT_BEFORE = `(pe.consent_given_at IS NULL
               OR pe.withdrawn_at IS NOT NULL
               OR (pe.is_child AND pe.guardian_name IS NULL))`;

// The column list must stay exactly as it is: CREATE OR REPLACE VIEW cannot
// drop or reorder columns, and other views and queries read these names.
const PHOTO_VIEW = (lacks, unlinkedRule) => `
  CREATE OR REPLACE VIEW report.v_publishable_photo AS
  SELECT ph.id, ph.entry_id, ph.source, ph.file_key, ph.mime_type, ph.size_bytes, ph.width, ph.height,
         ph.alt_text, ph.upload_status, ph.uploaded_by, ph.created_at, ph.uploaded_at, ph.is_hidden
  FROM core.photo ph
  LEFT JOIN field.field_entry e ON e.id = ph.entry_id
  LEFT JOIN field.review_status rs ON rs.id = e.review_status_id
  WHERE ph.upload_status = 'uploaded'
    AND NOT ph.is_hidden
    AND NOT ph.needs_review
    AND (ph.entry_id IS NULL OR rs.code = 'approved')
    AND NOT EXISTS (
      SELECT 1 FROM field.photo_person pp
      JOIN field.entry_person pe ON pe.id = pp.person_id
      WHERE pp.photo_id = ph.id
        AND ${lacks}
    )
    ${unlinkedRule}`;

// Rule (d) above.
const UNLINKED_RULE = `
    AND (
      ph.entry_id IS NULL
      OR ph.no_people
      OR EXISTS (SELECT 1 FROM field.photo_person pp WHERE pp.photo_id = ph.id)
      OR NOT EXISTS (
        SELECT 1 FROM field.entry_person pe
        WHERE pe.entry_id = ph.entry_id
          AND ${LACKS_CONSENT}
      )
    )`;

const STORY_VIEW = (lacks) => `
  CREATE OR REPLACE VIEW report.v_public_story AS
  SELECT s.id, s.title, s.slug, s.body, s.source_entry_id, s.photo_id, s.is_featured, s.published_at,
         s.created_by, s.created_at, s.updated_at, s.archived_at, s.archived_by,
         ae.pillar_id, ae.pillar_name, ae.project_id, ae.project_name
  FROM cms.story s
  JOIN report.v_approved_entry ae ON ae.id = s.source_entry_id
  WHERE s.published_at IS NOT NULL
    AND s.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM field.entry_person pe
                    WHERE pe.entry_id = s.source_entry_id
                      AND ${lacks})`;

const GRANT_TO_APP = (what, on) => `
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_app') THEN
      GRANT ${what} ON ${on} TO srandc_app;
    END IF;
  END $$;`;

exports.up = async function up(knex) {
  // --- 1. photos and consent
  await knex.raw('ALTER TABLE core.photo ADD COLUMN no_people boolean NOT NULL DEFAULT false');
  await knex.raw(`COMMENT ON COLUMN core.photo.no_people IS 'True when the field worker chose "No identifiable people" for this photo. A field photo with nobody linked and this not set is treated as possibly showing anyone recorded on its entry (see report.v_publishable_photo).'`);
  await knex.raw(PHOTO_VIEW(LACKS_CONSENT, UNLINKED_RULE));
  await knex.raw(`COMMENT ON VIEW report.v_publishable_photo IS 'Photos that may appear publicly: uploaded, not hidden, not waiting for review, from an approved entry (or a staff upload), nobody linked to it lacks consent, and, when nobody is linked to a field photo, either the worker chose "No identifiable people" or nobody on its entry lacks consent. Lacking consent = no consent time, a consent time in the future, withdrawn, or a child with no guardian.'`);
  await knex.raw(STORY_VIEW(LACKS_CONSENT));
  await knex.raw(`COMMENT ON VIEW report.v_public_story IS 'Published, non-archived stories whose source entry is approved and where no person in the entry lacks consent (no consent time, a consent time in the future, withdrawn, or a child with no guardian).'`);

  // --- 2. edits after approval
  await knex.raw('ALTER TABLE field.field_entry ADD COLUMN edited_after_approval_at timestamptz');
  await knex.raw('ALTER TABLE field.field_entry ADD COLUMN edited_after_approval_by int');
  await knex.raw('ALTER TABLE field.field_entry ADD CONSTRAINT field_entry_edited_after_approval_by_fk FOREIGN KEY (edited_after_approval_by) REFERENCES core.staff_user (id)');
  await knex.raw(`COMMENT ON COLUMN field.field_entry.edited_after_approval_at IS 'When the values of this entry were last changed while it was approved (a reviewer edit or an accepted change request). The entry stays approved; this makes the later change visible beside "Reviewed by".'`);
  await knex.raw(`COMMENT ON COLUMN field.field_entry.edited_after_approval_by IS 'The staff member who made that change.'`);

  // --- 3. newsletter sending
  await knex.raw('ALTER TABLE cms.donor_update DROP CONSTRAINT donor_update_ck1');
  await knex.raw(`ALTER TABLE cms.donor_update ADD CONSTRAINT donor_update_ck1 CHECK (status IN ('draft','approved','sending','sent'))`);
  await knex.raw('ALTER TABLE cms.donor_update ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now()');
  await knex.raw('ALTER TABLE cms.donor_update ADD COLUMN sent_by int');
  await knex.raw('ALTER TABLE cms.donor_update ADD COLUMN sent_at timestamptz');
  await knex.raw('ALTER TABLE cms.donor_update ADD COLUMN send_heartbeat_at timestamptz');
  await knex.raw('ALTER TABLE cms.donor_update ADD CONSTRAINT donor_update_sent_by_fk FOREIGN KEY (sent_by) REFERENCES core.staff_user (id)');
  // The heartbeat is written after every email. It must not count as "someone
  // edited the newsletter", so the trigger leaves updated_at alone for it.
  await knex.raw(`
    CREATE FUNCTION cms.donor_update_touch() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.send_heartbeat_at IS DISTINCT FROM OLD.send_heartbeat_at
         AND NEW.title = OLD.title AND NEW.body = OLD.body AND NEW.status = OLD.status THEN
        RETURN NEW;
      END IF;
      NEW.updated_at := now();
      RETURN NEW;
    END $$`);
  await knex.raw('CREATE TRIGGER donor_update_updated_at BEFORE UPDATE ON cms.donor_update FOR EACH ROW EXECUTE FUNCTION cms.donor_update_touch()');
  await knex.raw(`COMMENT ON COLUMN cms.donor_update.status IS 'draft, approved, sending (emails are going out; see crm.email_message.donor_update_id) or sent (every queued email was sent or failed).'`);
  await knex.raw(`COMMENT ON COLUMN cms.donor_update.updated_at IS 'Last change to the newsletter (kept current by a trigger). The edit form carries it to notice that someone else saved in the meantime.'`);
  await knex.raw(`COMMENT ON COLUMN cms.donor_update.sent_by IS 'The staff member who pressed Send.'`);
  await knex.raw(`COMMENT ON COLUMN cms.donor_update.sent_at IS 'When the last queued email was sent or failed.'`);
  await knex.raw(`COMMENT ON COLUMN cms.donor_update.send_heartbeat_at IS 'Written by the process that is sending, after every email. A heartbeat older than about a minute while the status is "sending" means the send was interrupted and can be continued.'`);
  // Newsletters sent before this version have no finish time; use the approval time.
  await knex.raw(`UPDATE cms.donor_update SET sent_at = COALESCE(approved_at, created_at) WHERE status = 'sent' AND sent_at IS NULL`);

  await knex.raw('ALTER TABLE crm.email_message ADD COLUMN donor_update_id int');
  await knex.raw('ALTER TABLE crm.email_message ADD CONSTRAINT email_message_donor_update_id_fk FOREIGN KEY (donor_update_id) REFERENCES cms.donor_update (id) ON DELETE SET NULL');
  // One email per subscriber per newsletter, whatever happens: the database
  // refuses a second row, so a double send cannot queue anyone twice.
  await knex.raw('CREATE UNIQUE INDEX email_message_donor_update_contact_uq ON crm.email_message (donor_update_id, contact_id) WHERE donor_update_id IS NOT NULL');
  await knex.raw('CREATE INDEX email_message_donor_update_status_idx ON crm.email_message (donor_update_id, status) WHERE donor_update_id IS NOT NULL');
  await knex.raw(`COMMENT ON COLUMN crm.email_message.donor_update_id IS 'The Donor Newsletter this email is one copy of (one row per subscriber, created as "queued" when the send starts). NULL for every other email, including newsletter test sends.'`);

  // --- 4. old story addresses
  await knex.raw(`
    CREATE TABLE cms.story_slug_history (
      slug varchar(120) NOT NULL,
      story_id int NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      CONSTRAINT story_slug_history_pk PRIMARY KEY (slug),
      CONSTRAINT story_slug_history_story_id_fk FOREIGN KEY (story_id) REFERENCES cms.story (id) ON DELETE CASCADE
    )`);
  await knex.raw('CREATE INDEX story_slug_history_story_id_idx ON cms.story_slug_history (story_id)');
  await knex.raw(`COMMENT ON TABLE cms.story_slug_history IS 'Web address names a story used to have. The public site redirects /stories/<old name> to the story''s current address. Filled by a trigger on cms.story; a name here is never given to a different story.'`);
  await knex.raw(`
    CREATE FUNCTION cms.story_remember_slug() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.slug IS DISTINCT FROM OLD.slug THEN
        -- The name the story takes now is current again, not history.
        DELETE FROM cms.story_slug_history WHERE slug = NEW.slug;
        INSERT INTO cms.story_slug_history (slug, story_id) VALUES (OLD.slug, NEW.id)
        ON CONFLICT (slug) DO UPDATE SET story_id = EXCLUDED.story_id, created_at = now();
      END IF;
      RETURN NEW;
    END $$`);
  await knex.raw('CREATE TRIGGER story_remember_slug AFTER UPDATE OF slug ON cms.story FOR EACH ROW EXECUTE FUNCTION cms.story_remember_slug()');
  await knex.raw(GRANT_TO_APP('SELECT, INSERT, UPDATE, DELETE', 'cms.story_slug_history'));
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER story_remember_slug ON cms.story');
  await knex.raw('DROP FUNCTION cms.story_remember_slug()');
  await knex.raw('DROP TABLE cms.story_slug_history');

  await knex.raw('DROP INDEX crm.email_message_donor_update_status_idx');
  await knex.raw('DROP INDEX crm.email_message_donor_update_contact_uq');
  await knex.raw('ALTER TABLE crm.email_message DROP CONSTRAINT email_message_donor_update_id_fk');
  await knex.raw('ALTER TABLE crm.email_message DROP COLUMN donor_update_id');

  await knex.raw('DROP TRIGGER donor_update_updated_at ON cms.donor_update');
  await knex.raw('DROP FUNCTION cms.donor_update_touch()');
  await knex.raw('ALTER TABLE cms.donor_update DROP CONSTRAINT donor_update_sent_by_fk');
  await knex.raw('ALTER TABLE cms.donor_update DROP COLUMN send_heartbeat_at');
  await knex.raw('ALTER TABLE cms.donor_update DROP COLUMN sent_at');
  await knex.raw('ALTER TABLE cms.donor_update DROP COLUMN sent_by');
  await knex.raw('ALTER TABLE cms.donor_update DROP COLUMN updated_at');
  // A newsletter caught mid-send counts as sent in the older version.
  await knex.raw(`UPDATE cms.donor_update SET status = 'sent' WHERE status = 'sending'`);
  await knex.raw('ALTER TABLE cms.donor_update DROP CONSTRAINT donor_update_ck1');
  await knex.raw(`ALTER TABLE cms.donor_update ADD CONSTRAINT donor_update_ck1 CHECK (status IN ('draft','approved','sent'))`);

  await knex.raw('ALTER TABLE field.field_entry DROP CONSTRAINT field_entry_edited_after_approval_by_fk');
  await knex.raw('ALTER TABLE field.field_entry DROP COLUMN edited_after_approval_by');
  await knex.raw('ALTER TABLE field.field_entry DROP COLUMN edited_after_approval_at');

  await knex.raw(STORY_VIEW(LACKS_CONSENT_BEFORE));
  await knex.raw(PHOTO_VIEW(LACKS_CONSENT_BEFORE, ''));
  await knex.raw('ALTER TABLE core.photo DROP COLUMN no_people');
};
