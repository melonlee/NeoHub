import React from 'react'

function IconBase({ children, size = 20, strokeWidth = 1.8, 'aria-hidden': ariaHidden = true, ...props }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={ariaHidden}
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  )
}

export const SearchIcon = (props) => <IconBase {...props}><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></IconBase>
export const ChatIcon = (props) => <IconBase {...props}><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.7 8.7 0 0 1-4.1-1L4 19l1.2-3.4A7.2 7.2 0 0 1 4 11.5 7.5 7.5 0 0 1 12 4a7.5 7.5 0 0 1 8 7.5Z" /></IconBase>
export const SettingsIcon = (props) => <IconBase {...props}><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z" /><path d="m19.4 15 .1.1a1.7 1.7 0 0 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 0 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 0 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 0 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 0 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 0 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 0 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 0 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z" /></IconBase>
export const UserIcon = (props) => <IconBase {...props}><circle cx="12" cy="8" r="3.2" /><path d="M5.5 20a6.5 6.5 0 0 1 13 0" /></IconBase>
export const TrashIcon = (props) => <IconBase {...props}><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5" /></IconBase>
export const EditIcon = (props) => <IconBase {...props}><path d="m4 16.5-.8 3.8 3.8-.8L18.5 8a2.1 2.1 0 0 0-3-3L4 16.5Z" /><path d="m14.5 6.5 3 3" /></IconBase>
export const SendIcon = (props) => <IconBase {...props}><path d="m21 3-7.2 18-3.7-7.1L3 10.2 21 3Z" /><path d="M10.1 13.9 21 3" /></IconBase>
export const PlusIcon = (props) => <IconBase {...props}><path d="M12 5v14M5 12h14" /></IconBase>
export const MenuIcon = (props) => <IconBase {...props}><path d="M4 6h16M4 12h16M4 18h16" /></IconBase>
export const CloseIcon = (props) => <IconBase {...props}><path d="m6 6 12 12M18 6 6 18" /></IconBase>
export const FeedbackIcon = (props) => <IconBase {...props}><path d="M7 10v9H4v-9h3Zm0 9h9.4a2 2 0 0 0 1.9-1.5l1.3-5A2 2 0 0 0 17.7 10H14l.6-3.2A1.5 1.5 0 0 0 13.1 5L9 10H7" /></IconBase>
export const CopyIcon = (props) => <IconBase {...props}><rect x="8" y="8" width="11" height="12" rx="1.5" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></IconBase>
export const SparkleIcon = (props) => <IconBase {...props}><path d="m12 3 1.3 5.7L19 10l-5.7 1.3L12 17l-1.3-5.7L5 10l5.7-1.3L12 3ZM19 16l.6 2.4L22 19l-2.4.6L19 22l-.6-2.4L16 19l2.4-.6L19 16Z" /></IconBase>

// Short aliases are useful when the consuming component only needs one icon.
export { SearchIcon as Search, ChatIcon as Chat, SettingsIcon as Settings, UserIcon as User, TrashIcon as Trash, EditIcon as Edit, SendIcon as Send, PlusIcon as Plus, MenuIcon as Menu, CloseIcon as Close, FeedbackIcon as Feedback, CopyIcon as Copy, SparkleIcon as Sparkle }


export const ArrowRightIcon = (props) => <IconBase {...props}><path d="M5 12h14M13 6l6 6-6 6" /></IconBase>
export const ArrowLeftIcon = (props) => <IconBase {...props}><path d="M19 12H5m6 6-6-6 6-6" /></IconBase>
export const GlobeIcon = (props) => <IconBase {...props}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></IconBase>
export const LightningIcon = (props) => <IconBase {...props}><path d="m13 2-9 12h7l-1 8 9-12h-7l1-8Z" /></IconBase>
export const WarningIcon = (props) => <IconBase {...props}><path d="m12 3 9 17H3L12 3Z" /><path d="M12 9v5m0 3h.01" /></IconBase>
export const EyeIcon = (props) => <IconBase {...props}><path d="M2.5 12s3.5-5 9.5-5 9.5 5 9.5 5-3.5 5-9.5 5-9.5-5-9.5-5Z" /><circle cx="12" cy="12" r="2.4" /></IconBase>
export const EyeOffIcon = (props) => <IconBase {...props}><path d="m3 3 18 18M10.6 10.7a2.4 2.4 0 0 0 3.3 3.3M7.1 7.2C4.2 8.5 2.5 12 2.5 12s3.5 5 9.5 5c1.2 0 2.3-.2 3.3-.6M16.9 16.8c2.9-1.3 4.6-4.8 4.6-4.8s-3.5-5-9.5-5c-1.2 0-2.3.2-3.3.6" /></IconBase>
export const ImageIcon = (props) => <IconBase {...props}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9" r="1.4" /><path d="m4 17 4.5-4.5 3 3 2.5-2.5L20 19" /></IconBase>
export const SmileIcon = (props) => <IconBase {...props}><circle cx="12" cy="12" r="9" /><path d="M8 14.5c1 1.3 2.3 2 4 2s3-.7 4-2M9 9.5h.01M15 9.5h.01" /></IconBase>
export const MoreIcon = (props) => <IconBase {...props}><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></IconBase>
export const ThumbsUpIcon = (props) => <IconBase {...props}><path d="M7 10v9H4v-9h3Zm0 9h9.4a2 2 0 0 0 1.9-1.5l1.3-5A2 2 0 0 0 17.7 10H14l.6-3.2A1.5 1.5 0 0 0 13.1 5L9 10H7" /></IconBase>
export const ThumbsDownIcon = (props) => <ThumbsUpIcon {...props} style={{ ...(props.style || {}), transform: `rotate(180deg) ${props.style?.transform || ''}` }} />
export const LibraryIcon = (props) => <IconBase {...props}><rect x="4" y="4" width="4.5" height="16" rx="1" /><rect x="10" y="4" width="4.5" height="16" rx="1" /><path d="m16.4 5.6 3.4-.9 3 14.6-3.4.9-3-14.6Z" /></IconBase>
export const FolderIcon = (props) => <IconBase {...props}><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2H19a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z" /></IconBase>
export const FileIcon = (props) => <IconBase {...props}><path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5l-5-5Z" /><path d="M13.5 3.5v5h5" /></IconBase>
export const CalendarIcon = (props) => <IconBase {...props}><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></IconBase>
export const ListIcon = (props) => <IconBase {...props}><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" /></IconBase>
export const OpenExternalIcon = (props) => <IconBase {...props}><path d="M14 4h6v6M20 4l-8.5 8.5" /><path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5" /></IconBase>
