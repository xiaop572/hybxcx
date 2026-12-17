const { queryFees } = require('../settlement/query')

Page({
  data: {
    title: '住院费用查询',
    hint: '请填写入院时登记的姓名和手机号'
  },
  queryFees
})
