import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App, { preloadPages } from './App.tsx'
import { getBlogPost, getSite } from './api'

// Take over only when there's something to draw.
// Content routes arrive as complete HTML. Mounting before /api/site
// answered replaced that HTML with a loading hero, and when the request
// failed or a crawler wasn't allowed to make it, every guide on the site
// rendered as the same 21-word error screen. Now the served page stays
// put until the data is here, and stays for good if it never comes.
// The empty shell (search, portal, admin) has nothing to keep, so it
// mounts right away and shows the app's own loading and error states.
const root = document.getElementById('root')!
const served = !!document.querySelector('meta[name="x-static-route"]') && root.childElementCount > 0
const mount = () => createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
// Pages drawn from the second chunk wait for it too, so the served page is
// replaced by the finished one and not by an empty frame.
const second = /^\/(blog\/|market\/|page\/(buying|selling|finance|contact))/.test(window.location.pathname)
// An article needs its own text as well. If that request fails, the served
// article stays, which beats replacing it with an error.
const article = /^\/blog\/([^/]+)\/?$/.exec(window.location.pathname)
if (served) Promise.all([getSite(), second ? preloadPages() : null, article ? getBlogPost(decodeURIComponent(article[1])) : null]).then(mount).catch(() => { /* the served page is complete on its own */ })
else mount()
