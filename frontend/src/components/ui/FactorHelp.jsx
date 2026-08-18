import React from 'react';
import { Popover } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';

/**
 * 影响因素口径说明
 * ------------------------------------------------------------------
 * 用户批注：「每一个影响因素都要有变动的口径说明，不然怎么知道这是怎么回事？」
 *
 * 光写一句"季节系数"没有意义 —— 读的人要知道三件事：
 *   ① 这个数进的是哪一步计算（相加还是相乘，作用在哪个季度）；
 *   ② 不动它的时候系统用的是什么（最容易误解的一条：增速滑杆停在 0
 *      并不是"增速 0%"，而是"沿用历史环比"）；
 *   ③ 调了它会连带影响哪些数字。
 * 每个因素都按这三段写。
 */
export default function FactorHelp({ title, formula, idle, effect, range }) {
  const content = (
    <div className="fh">
      {formula && (
        <div className="fh-sec">
          <b>怎么参与计算</b>
          <div className="fh-formula">{formula}</div>
        </div>
      )}
      {idle && (
        <div className="fh-sec">
          <b>不调它时是什么</b>
          <div>{idle}</div>
        </div>
      )}
      {range && (
        <div className="fh-sec">
          <b>取值含义</b>
          <div>{range}</div>
        </div>
      )}
      {effect && (
        <div className="fh-sec">
          <b>调了会影响</b>
          <div>{effect}</div>
        </div>
      )}
    </div>
  );
  return (
    <Popover content={content} title={title} placement="bottomLeft"
      overlayClassName="fh-pop" trigger={['hover', 'click']}>
      <QuestionCircleOutlined className="fh-icon" tabIndex={0} aria-label={`${title} 口径说明`} />
    </Popover>
  );
}
