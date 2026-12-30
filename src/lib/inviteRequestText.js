const EN_ERRORS = {
  INVALID_EMAIL: 'Enter a valid email address.',
  TOO_MANY_ATTEMPTS: 'Too many attempts. Please try again later.',
  REQUEST_STATE_CONFLICT: 'This request has changed. Refresh the list and try again.',
  INVITE_REQUEST_NOT_FOUND: 'This request could not be found.',
  INVALID_REQUEST_NOTE: 'Notes can contain up to 1,000 characters.',
  INVALID_REQUEST_ACTION: 'This action is not available.',
  UNAUTHENTICATED: 'Please log in to continue.',
  ADMIN_REQUIRED: 'Administrator access is required.',
}

export function inviteRequestError(error, language) {
  return language === 'zh'
    ? (error.code ? error.message : '暂时无法完成操作，请稍后重试。')
    : (EN_ERRORS[error.code] || 'Unable to complete this request. Please try again.')
}
