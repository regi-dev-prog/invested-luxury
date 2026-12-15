import { createClient } from 'next-sanity'

import { apiVersion, dataset, projectId } from '../env'

export const client = createClient({
  projectId,
  dataset,
  apiVersion,
  // Keep this true. Every page read goes through this client; with
  // useCdn:false they count against the 250k/month API quota, which ran out
  // by Dec 15, 2026. The CDN quota is 1M. If a rebuild lands just before the
  // CDN has the new version, the next rebuild (pages: revalidate = 300)
  // picks it up.
  useCdn: true,
})
