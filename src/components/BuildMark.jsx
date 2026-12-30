import React from 'react'
import { buildLocked, buildTried } from '../lib/buildIntro'

/** Corner mark on a Build entry: PRO when the account cannot use it yet, otherwise a dot until the first visit. */
export default function BuildMark({ user }) {
  if (buildLocked(user)) return <sup className="build-mark build-mark--pro">PRO</sup>
  if (user?.email && !buildTried(user.id)) return <sup className="build-mark build-mark--new" aria-hidden="true" />
  return null
}
