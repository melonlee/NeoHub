import React, { useEffect, useRef, useState } from 'react'
import { requestInvite } from '../lib/authClient'
import { inviteRequestError } from '../lib/inviteRequestText'

export default function InviteRequestForm({ email, onEmailChange, onBack, language }) {
  const zh = language === 'zh'
  const [pending, setPending] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState(false)
  const request = useRef(null)
  const heading = useRef(null)
  const emailInput = useRef(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => { if (success) heading.current?.focus() }, [success])

  const submit = async event => {
    event.preventDefault()
    if (request.current) return
    if (email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      setInvalid(true)
      setError(zh ? '请输入有效的邮箱地址。' : 'Enter a valid email address.')
      emailInput.current?.focus()
      return
    }
    const controller = new AbortController()
    request.current = controller
    setPending(true); setError(''); setInvalid(false)
    try {
      await requestInvite(email.trim(), { signal: controller.signal })
      if (!controller.signal.aborted) setSuccess(true)
    } catch (failure) {
      if (!controller.signal.aborted) setError(inviteRequestError(failure, language))
    } finally {
      if (!controller.signal.aborted) { request.current = null; setPending(false) }
    }
  }

  return <form className="signup-form invite-request-form" onSubmit={submit} noValidate aria-busy={pending}>
    <div className="signup-form__intro">
      <h1 ref={heading} tabIndex={-1}>{success ? (zh ? '申请已收到' : 'Request received') : (zh ? '申请加入 NeoHub' : 'Join NeoHub')}</h1>
      <p className="signup-form__subtitle">{success
        ? (zh ? '请留意邮箱，审核通过后我们会通过邮件联系你。' : 'Keep an eye on your inbox. We’ll email you if your request is approved.')
        : (zh ? '留下邮箱，审核通过后我们会通过邮件联系你。' : 'Leave your email. We’ll contact you when your request is approved.')}</p>
    </div>
    {success ? <div className="invite-request-form__receipt" role="status">
      <span>{zh ? '申请邮箱' : 'Your email'}</span><strong>{email.trim()}</strong>
      <p>{zh ? '无需重复申请。收到邀请码后，即可返回完成注册。' : 'There’s no need to apply again. Return to sign up once you receive an invite code.'}</p>
    </div> : <div className="signup-form__fields">
      <label htmlFor="invite-request-email">{zh ? '邮箱地址' : 'Email address'}</label>
      <input ref={emailInput} id="invite-request-email" type="email" autoComplete="email" autoFocus placeholder="you@example.com" value={email} onChange={event => { onEmailChange(event.target.value); setInvalid(false); setError('') }} maxLength={254} required disabled={pending} aria-invalid={invalid || undefined} aria-describedby={error ? 'invite-request-error' : 'invite-request-privacy'} />
    </div>}
    <div className="signup-form__actions">
      {!success && <p id="invite-request-privacy" className="signup-form__terms">{zh ? '邮箱仅用于申请审核和邀请通知。' : 'Your email is used for reviewing your request and sending your invitation.'}</p>}
      {error && <p id="invite-request-error" className="signup-form__error" role="alert">{error}</p>}
      {!success && <button type="submit" className="signup-form__submit" disabled={pending}>{pending ? (zh ? '正在提交…' : 'Submitting…') : (zh ? '申请邀请码' : 'Request an invite')}</button>}
      <p className="signup-form__login"><button type="button" onClick={onBack} disabled={pending}>{zh ? '已有邀请码，返回注册' : 'Have an invite code? Back to sign up'}</button></p>
    </div>
  </form>
}
