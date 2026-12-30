import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './components/state-ui.css'
import './styles.css'
import './responsive.css'
import './components/chat-refinement.css'
import './components/navigation-refinement.css'
import './workspace.css'
import './brand.css'
import './mobile.css'

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
