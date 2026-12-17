const { queryFees } = require('../settlement/query')

Page({
  data: {
    title: '门诊费用查询',
    hint: '请填写就诊时登记的姓名和手机号'
  },
  queryFees
})
