// What contract version 3 changes for the caller of a contextual tool: internal people have the rank they
// currently hold in the context of an artefact, and no artefact carries a level of its own.
export const inheritedDescriptions: Record<string, string> = {
  publish:
    'Create an artefact in one context or, with mode, publish a revision of one you can edit, with inline content or stored upload IDs. A revision keeps the context, visibility and groups. A new artefact is private by default with no groups. Internal people always have the rank they currently hold in its context: nothing sets, limits or removes that access, so creating one also needs the power to open to that context internally (else power_missing). Report the URL, revision, context and audience returned.',
  create_uploads:
    'Prepare binary or large files for publish, in the context returned: the one of a new artefact, or the one that an artefact you can edit already has. A new artefact also needs the power to open to that context internally (else power_missing, and nothing is prepared). PUT each file to its single-use URL with exact Content-Length, except when alreadyStored is true, then use the uploadId and path in publish. Publication never moves them to another context. Never share upload URLs.',
  get_artefact:
    'Inspect the head, owner, your access, tags, files and entry URL. Internal members also see whether the head has speaker notes. sharing gives the context, when you are attached to it, and facts about you there: inheritedRank, the rank you currently hold on its artefacts, and openings to identified external groups and to anonymous readers. openings.internal only matters for creating or restoring an artefact there. An opening is no right on the artefact: only a Manager can use one. Managers also see whether groups have access (never which: see set_audience) and keyless share-link metadata. Keep the revision for conditional writes.',
  set_visibility:
    'Change canonical visibility without publishing a revision. Public lets everyone read. Private only means not public: internal people keep the rank they hold in the context, and groups and share links stay. Making a private artefact public needs a context (else unbound_context) and sharing.openings.anonymous (else power_missing, or ceiling_route for a service): a refusal changes nothing. Keeping it public or making it private needs neither. Report the resulting visibility.',
  set_audience:
    'Change visibility and group grants as one write, without publishing a revision. Requires Manager access. Internal people always have the rank they currently hold in the context of the artefact, and nothing here changes it. In that context, a new external group and public visibility each need their own power (sharing.openings in get_artefact); a new internal group needs none, only that it is eligible there. Omitted values are unchanged; share links never change. Any change of groups must confirm the current ones: without a current presentation nothing is written, and the refusal audience_changed returns them with a presentation. Show them, get approval, then call again with it. Find groups to add with list_groups. inherited_access_fixed, power_missing, unbound_context, ceiling_route and target_not_eligible are refusals: do not retry them. target_not_eligible never says which group or why. unavailable is temporary. In every case nothing was written.',
}

export const inheritedAudience =
  'Separate from the context, and for a new artefact only: a field left out keeps its default. Change the visibility and groups of an existing one with set_audience.'

// The rule of the instructions about the audience.
export const inheritedAudienceRule =
  '- The audience is a separate decision. By default the artefact is private with no groups or links. Private means not public: internal people always have the rank they currently hold in that context, which nothing on the artefact sets, limits or removes. Tell the person so before publishing. Any other audience needs explicit approval. power_missing means the context does not allow that access, or a new artefact at all; never pick another context to avoid it.'
