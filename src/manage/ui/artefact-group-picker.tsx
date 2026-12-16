import type { Config } from '../../config'
import { artefactAccessValues } from '../../core/artefact-access'
import type { ArtefactGroupOption } from '../../core/artefact-group-options'
import { artefactLabels } from './artefact-labels'
import { groupKindLabel } from './group-labels'

export function ArtefactGroupPicker({ config, options }: { config: Config; options: ArtefactGroupOption[] }) {
  const copy = artefactLabels(config)
  const kinds = Map.groupBy(options, ({ kind }) => kind)
  return (
    <>
      <label>
        {copy.addGroup}
        <select name="groupChoice">
          <option value="">{copy.chooseGroup}</option>
          {Array.from(kinds, ([kind, groups]) => (
            <optgroup label={groupKindLabel(config, kind)}>
              {groups.map(({ id, slug, name }) => (
                <option value={`${slug} ${id}`}>
                  {name} ({slug})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label>
        {copy.groupLevel}
        <select name="groupAccess">
          {artefactAccessValues.map((level) => (
            <option value={level}>{copy.levels[level]}</option>
          ))}
        </select>
      </label>
    </>
  )
}
