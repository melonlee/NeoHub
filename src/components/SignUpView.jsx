import React, { useEffect, useRef, useState } from 'react'
import { EyeIcon, EyeOffIcon } from '../icons'
import { loginAccount, registerAccount } from '../lib/authClient'
import SignupVideoPanel from './SignupVideoPanel'
import InviteRequestForm from './InviteRequestForm'

export default function SignUpView({ mode = 'signup', language = 'zh', onAuthModeChange, onAuthenticated, authNotice = '', t }) {
  const zh = language === 'zh'
  const login = mode === 'login'
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [applying, setApplying] = useState(false)
  const requestRef = useRef(null)
  useEffect(() => () => requestRef.current?.abort(), [])
  useEffect(() => { setApplying(false) }, [mode])

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (pending) return
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setError(zh ? '请输入有效的邮箱地址。' : 'Enter a valid email address.'); return }
    if (!password || (!login && (password.length < 8 || password.length > 128))) { setError(zh ? '密码需要 8–128 个字符。' : 'Use a password with 8–128 characters.'); return }
    const controller = new AbortController()
    requestRef.current = controller
    setPending(true)
    setError('')
    try {
      const { user } = await (login ? loginAccount : registerAccount)({ email: email.trim(), password, ...(!login ? { displayName: displayName.trim(), inviteCode: inviteCode.trim() } : {}) }, { signal: controller.signal })
      if (!controller.signal.aborted) onAuthenticated(user)
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message)
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return (
    <div className="signup-view">
      <SignupVideoPanel language={language} t={t} />
      <section className="signup-view__form-panel">
        {applying && !login ? <InviteRequestForm email={email} onEmailChange={setEmail} onBack={() => setApplying(false)} language={language} /> : <form className="signup-form" onSubmit={handleSubmit} noValidate aria-busy={pending}>
          <div className="signup-form__intro">
            <h1>{login ? (zh ? '欢迎回来' : 'Welcome back') : text('signup.title', 'Welcome to NeoHub')}</h1>
            <p className="signup-form__subtitle">{login ? (zh ? '登录，继续你的创作。' : 'Log in to continue your work.') : text('signup.subtitle', 'Sign up with your email.')}</p>
          </div>
          <div className="signup-form__fields">
            {!login && <><div className="signup-form__invite-label"><label htmlFor="signup-invite">{zh ? '邀请码' : 'Invite code'}</label><button type="button" disabled={pending} onClick={() => { setError(''); setApplying(true) }}>{zh ? '没有邀请码？申请加入' : 'No invite code? Request access'}</button></div><input id="signup-invite" value={inviteCode} onChange={event => setInviteCode(event.target.value.toUpperCase())} placeholder="FAI-XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} maxLength={32} disabled={pending} /></>}
            {!login && <><label htmlFor="signup-name">{zh ? '昵称（可选）' : 'Display name (optional)'}</label><input id="signup-name" value={displayName} onChange={event => setDisplayName(event.target.value)} autoComplete="nickname" maxLength={80} disabled={pending} /></>}
            <label htmlFor="signup-email">{text('signup.email', 'Email address')}</label>
            <input id="signup-email" type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder={text('signup.emailPlaceholder', 'you@example.com')} autoComplete="email" maxLength={254} required disabled={pending} />
            <label htmlFor="signup-password">{text('signup.password', 'Password')}</label>
            <div className="signup-form__password">
              <input id="signup-password" type={showPassword ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} placeholder={login ? (zh ? '输入密码' : 'Your password') : (zh ? '至少 8 个字符' : 'At least 8 characters')} autoComplete={login ? 'current-password' : 'new-password'} maxLength={128} required disabled={pending} aria-describedby={error ? 'auth-error' : undefined} />
              <button type="button" onClick={() => setShowPassword(value => !value)} aria-label={text(showPassword ? 'signup.hidePassword' : 'signup.showPassword', showPassword ? 'Hide password' : 'Show password')}>{showPassword ? <EyeOffIcon size={20} /> : <EyeIcon size={20} />}</button>
            </div>
          </div>
          <div className="signup-form__actions">
            {error && <p className="signup-form__error" id="auth-error" role="alert">{error}</p>}
            {!error && authNotice && <p className="signup-form__notice" role="status">{authNotice}</p>}
            <button type="submit" className="signup-form__submit" disabled={pending}>{pending ? (zh ? '请稍候…' : 'Please wait…') : login ? (zh ? '登录' : 'Log in') : (zh ? '注册' : 'Create account')}</button>
            <p className="signup-form__login">{login ? (zh ? '还没有账号？' : 'New here?') : text('signup.loginPrompt', 'Already have an account?')} <button type="button" onClick={() => onAuthModeChange(login ? 'signup' : 'login')} disabled={pending}>{login ? (zh ? '注册' : 'Sign up') : text('signup.login', 'Login')}</button></p>
          </div>
        </form>}
        <footer className="signup-view__footer">{applying && !login ? (zh ? '为每一个好想法，留一个位置。' : 'Make room for your next idea.') : (zh ? '你的对话和作品会保存在账号里。' : 'Your conversations and work are saved to your account.')}</footer>
      </section>
    </div>
  )
}
