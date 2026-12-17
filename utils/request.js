const loginRoute = 'pages/login/login'
let loginPromptPending = false
let promptVersion = 0

function invalidateLoginPrompts() {
  // 登录页退出或本轮提示结束后，旧请求不能再次触发登录。
  promptVersion++
}

function isLoginPage() {
  const pages = getCurrentPages()
  const current = pages[pages.length - 1]
  return current && current.route === loginRoute
}

function promptLogin() {
  if (loginPromptPending || isLoginPage()) return

  loginPromptPending = true
  const version = promptVersion
  const finish = () => {
    loginPromptPending = false
    invalidateLoginPrompts()
  }
  wx.showModal({
    title: '提示',
    content: '请登录后使用',
    complete: res => {
      if (!res.confirm || version !== promptVersion || isLoginPage()) {
        finish()
        return
      }
      wx.navigateTo({
        url: '/' + loginRoute,
        complete: finish
      })
    }
  })
}

function req({ autoPromptLogin = true, ...options }) {
  const token = wx.getStorageSync('token')
  const version = promptVersion
  wx.request({
    ...options,
    header: {
      Authorization: 'Bearer ' + token
    },
    success: res => {
      if (autoPromptLogin && res.data && res.data.code == 14007) {
        // 启动期间旧 token 可能先失效，等本次会话更新后再判断。
        const checkLogin = () => {
          if (version === promptVersion && token === wx.getStorageSync('token')) {
            promptLogin()
          }
        }
        const pending = getApp().sessionPending
        if (pending) pending.then(checkLogin)
        else checkLogin()
        return
      }
      options.success && options.success(res)
    }
  })
}

module.exports = {
  req,
  promptLogin,
  invalidateLoginPrompts
}
