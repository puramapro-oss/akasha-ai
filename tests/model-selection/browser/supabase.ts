// Browser fixture only. Image history comes from the test tab's session storage.
export function createClient() {
  const historyQuery = {
    select: () => historyQuery,
    eq: () => historyQuery,
    order: () => historyQuery,
    limit: () => historyQuery,
    abortSignal: () => Promise.resolve({ data: JSON.parse(sessionStorage.getItem('fixture-images') ?? '[]'), error: null }),
  }
  return {
    auth: { getUser: async () => ({ data: { user: { id: sessionStorage.getItem('fixture-user') ?? 'fixture-user' } }, error: null }) },
    from: (table: string) => {
      if (table === 'generations') return historyQuery
      throw new Error('Database access is forbidden in browser fixture')
    },
  }
}
