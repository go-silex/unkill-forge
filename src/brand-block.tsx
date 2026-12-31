import { brandMark } from './brand'
import type { Config } from './config'

export function BrandBlock({
  config,
  variant,
  icon,
}: {
  config: Config
  variant?: 'home-link'
  icon?: boolean
}) {
  const content = (
    <>
      {icon && <img class="forge-brand__icon" src={brandMark(config, 'favicon')} alt="" />}
      <img class="forge-brand__logo" src={brandMark(config, 'logo')} alt="" />
      {config.brand.label ?? config.name}
    </>
  )
  if (variant === 'home-link')
    return (
      <a class="forge-brand" href="/">
        {content}
      </a>
    )
  return <div class="forge-brand">{content}</div>
}
