import { artefactTitleMaxLength } from '../../core/artefact-head'
import { artefactTagMaxLength } from '../../core/artefact-tags'
import { tagFamily } from '../../core/catalogue-filter'
import { folderFamily } from '../../core/folders'
import { TagChips } from '../../tag-chips'
import { lifecycleLabels } from './document-lifecycle-labels'
import type { DocumentView } from './document-view'
import { Action } from './page'

// The tags outside every configured family, which the plain field edits.
export const otherTags = ({ config, artefact }: DocumentView) =>
  artefact.tags.filter((tag) => !tagFamily(config.catalogueFacets, tag))

// What classifies the document: values for a reader, fields for an Editor. The folder and the type are
// ordinary tags of the configured families. Each form saves only what it shows.
export function DocumentFields(view: DocumentView) {
  const { config, artefact, families, folderNames, place } = view
  const labels = lifecycleLabels(config)
  const values = config.catalogueFacets.map(({ prefix, label }) => ({
    prefix,
    label: label[config.locale],
    current: artefact.tags.flatMap((tag) =>
      tagFamily(config.catalogueFacets, tag)?.prefix === prefix ? [tag.slice(prefix.length)] : [],
    ),
  }))
  const { compare } = new Intl.Collator(config.locale, { numeric: true })
  const folders = folderFamily(config.catalogueFacets)?.prefix
  const nameOf = (prefix: string, value: string) => folderNames.get(prefix + value) ?? value
  // Two folders can have one name: a choice that files the document also shows the value of the tag.
  const choiceOf = (prefix: string, value: string) => {
    const name = folderNames.get(prefix + value)
    return name ? `${name} · ${value}` : value
  }
  const other = otherTags(view)
  if (artefact.access === 'reader')
    return (
      <>
        <dl class="forge-detail__audience">
          <dt>{labels.titleField}</dt>
          <dd>{artefact.title}</dd>
          {values.map(({ prefix, label, current }) => (
            <>
              <dt>{label}</dt>
              <dd>{current.map((value) => nameOf(prefix, value)).join(', ') || labels.noValue}</dd>
            </>
          ))}
        </dl>
        <TagChips tags={other} />
      </>
    )
  const fields = { artefactId: artefact.id }
  return (
    <section class="forge-panel-card">
      <Action
        action="title"
        label={labels.saveTitle}
        fields={{ ...fields, updatedAt: artefact.updatedAt }}
        path={place.action}
      >
        <label>
          {labels.titleField}{' '}
          <input name="title" value={artefact.title} required maxlength={artefactTitleMaxLength} />
        </label>
      </Action>
      {values.map(({ prefix, label, current }) => {
        const known = families.find((family) => family.prefix === prefix)?.values ?? []
        const choices = [...new Set([...known.map(({ tag }) => tag.slice(prefix.length)), ...current])].sort()
        if (prefix === folders) choices.sort((a, b) => compare(choiceOf(prefix, a), choiceOf(prefix, b)))
        const hint = `forge-family-${prefix}-hint`
        return (
          <Action
            action="family"
            label={labels.saveValue(label)}
            fields={{ ...fields, family: prefix }}
            path={place.action}
          >
            {current.length > 1 && (
              <p>{labels.severalValues(current.map((value) => choiceOf(prefix, value)).join(', '))}</p>
            )}
            <label>
              {label}{' '}
              <select name="value">
                <option value="">{labels.noValue}</option>
                {choices.map((value) => (
                  <option value={value} selected={value === current[0]}>
                    {choiceOf(prefix, value)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {labels.addValue(label)}{' '}
              <input
                name="added"
                maxlength={artefactTagMaxLength - prefix.length}
                pattern="[a-z0-9\-]*[a-z0-9]"
                title={labels.addValueHint}
                autocapitalize="none"
                aria-describedby={hint}
              />
            </label>
            <small id={hint}>{labels.addValueHint}</small>
          </Action>
        )
      })}
      {values.length > 0 && <p>{labels.accessUnchanged}</p>}
      <TagChips tags={other} />
    </section>
  )
}
