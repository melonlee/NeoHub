import React from 'react'
import { BRAND } from '../brand'
import BrandLockup from './BrandLockup'

export default function SignupVideoPanel({ t, language = 'zh' }) {
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  return (
    <section className="signup-video" aria-label={text('signup.film', BRAND.name)}>
      <div className="signup-video__shade" aria-hidden="true" />
      <div className="signup-view__preview-brand"><BrandLockup language={language} /></div>
      <div className="signup-video__caption">
        <p className="signup-video__motto">{text('brand.motto', BRAND.motto)}</p>
      </div>
    </section>
  )
}
