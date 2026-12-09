import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BookOpen, Compass, Network } from 'lucide-react';
import { Link } from 'react-router-dom';
import { studyApi } from '@/api';

export function GraphsPage() {
  const graphsQuery = useQuery({
    queryKey: ['graphs'],
    queryFn: () => studyApi.listGraphs(),
  });
  const graphs = graphsQuery.data ?? [];

  const statusLabel: Record<string, string> = {
    ready: '正式路线 · 已开放',
    sparse: '目标探索 · 进行中',
    preparing: '后台备课中',
  };

  return (
    <main className="graphs-page page-enter">
      <section className="graphs-hero">
        <div className="hero-index">STUDY ATLAS / F1–F4 DEMO</div>
        <h1>
          让每一次偏离，
          <br />
          <em>都能回到原处。</em>
        </h1>
        <p>主线、兴趣支线、节点黑板与旧记录不再彼此割裂。支持教材导入、目标探索、Keeper 整理与计时自测。</p>
      </section>

      <section className="graph-collection" aria-label="我的学习图">
        <div className="section-heading">
          <span>我的学习图</span>
          <span>{graphs.length} 张图</span>
        </div>

        <div className="graph-list-stack">
          {graphs.map((graph) => (
            <div key={graph.id} className="graph-card">
              <div className="graph-card-icon">
                {graph.mode === 'textbook' ? <Network size={25} /> : <Compass size={25} />}
              </div>
              <div className="graph-card-copy">
                <span className="status-pill">
                  {graph.mode === 'textbook' ? '教材入口' : '目标入口'} · {statusLabel[graph.status] ?? graph.status}
                </span>
                <h2>{graph.title}</h2>
                <p>{graph.goal}</p>
              </div>
              <div className="graph-card-actions-col">
                <Link to={`/workspace/${graph.id}`} className="graph-card-action">
                  进入黑板工作台 <ArrowRight size={18} />
                </Link>
                {graph.mode === 'goal' && (
                  <Link to={`/prepare/goal?graphId=${graph.id}`} className="micro-btn">
                    管理里程碑与候选
                  </Link>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="entry-grid">
          <Link to="/prepare/textbook" className="entry-card">
            <BookOpen size={22} />
            <div>
              <h3>从教材开始</h3>
              <p>上传教材、完成一次性导入问卷、可选资料整理与图示偏好，后台编排后开放全书路线。</p>
            </div>
            <span>进入</span>
          </Link>
          <Link to="/prepare/goal" className="entry-card">
            <Compass size={22} />
            <div>
              <h3>从目标开始</h3>
              <p>设定目标与可选期限（7 天门槛），管理里程碑多轮闭环、采纳候选并随时发起综合自测。</p>
            </div>
            <span>进入</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
