// src/auth/AuthProvider.jsx
// Menyimpan siapa yang sedang login, dan menyediakan fungsi login dan logout.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getProfile, login as loginRequest } from '../api/authApi'
import { setUnauthorizedHandler } from '../api/http'
import { AuthContext } from './AuthContext'
import { tokenStore } from './tokenStore'

export default function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  // ready = false selama kita masih memeriksa token yang tersimpan.
  const [ready, setReady] = useState(() => !tokenStore.get())
  const [notice, setNotice] = useState(null)
  const noticeTimer = useRef(null)

  const logout = useCallback(() => {
    if (noticeTimer.current) {
      window.clearTimeout(noticeTimer.current)
      noticeTimer.current = null
    }
    tokenStore.clear()
    setUser(null)
    setNotice(null)
  }, [])

  // Saat aplikasi dibuka: kalau ada token tersimpan, tanyakan ke gateway apakah masih sah.
  useEffect(() => {
    if (!tokenStore.get()) return

    getProfile()
      .then((res) => setUser(res.data))
      // Token yang ditolak (401) dibersihkan oleh handler di bawah. Kegagalan jaringan
      // tidak menghapus token, jadi pengguna tidak keluar hanya karena gateway sempat mati.
      .catch(() => {})
      .finally(() => setReady(true))
  }, [])

  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    },
    [],
  )

  // Saat gateway menolak token di tengah pemakaian: keluarkan pengguna dan beri tahu.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      logout()
      setNotice({
        type: 'info',
        message: 'Sesi kamu sudah berakhir. Silakan masuk lagi.',
      })
    })

    return () => setUnauthorizedHandler(null)
  }, [logout])

  const login = useCallback(async (username, password) => {
    const res = await loginRequest(username, password)
    tokenStore.set(res.data.token)
    setUser(res.data.user)
    setNotice({ type: 'success', message: 'Login berhasil.' })
    noticeTimer.current = window.setTimeout(() => {
      setNotice(null)
      noticeTimer.current = null
    }, 4000)
  }, [])

  const value = useMemo(
    () => ({ user, ready, notice, login, logout }),
    [user, ready, notice, login, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}