import React from 'react'
import { BRAND, publisherCredit } from '../brand'

export default function BrandLockup({ className = '', language = 'zh' }) {
  return (
    <span className={`fantasy-brand${className ? ` ${className}` : ''}`}>
      <img src={BRAND.logo} alt="" aria-hidden="true" />
      <span className="fantasy-brand__name">{BRAND.name}</span>
      <span className="fantasy-brand__en">{publisherCredit(language)}</span>
    </span>
  )
}
