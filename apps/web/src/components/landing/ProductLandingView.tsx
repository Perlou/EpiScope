import {
  ArrowRight,
  Box,
  Check,
  CloudUpload,
  Cpu,
  HardDrive,
  Layers,
  Moon,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Zap,
} from 'lucide-react';
import { useThemeStore } from '@/store/useThemeStore';

interface ProductLandingViewProps {
  onEnterStudio: () => void;
  onOpenSignup: () => void;
  onOpenEnterpriseBilling: () => void;
  onOpenLocalSource: () => void;
}

const CAPABILITIES = [
  {
    icon: Layers,
    color: 'text-violet-400',
    title: '60 FPS 多模态 3D 工业工作台',
    desc: '浏览器端零上传直开 .mcap / .parquet / .urdf + .stl，支持 PointCloud2 百万点云、TF 坐标系树、Franka & ALOHA 多机型与 Foxglove WebSocket 真机实时流。',
  },
  {
    icon: CloudUpload,
    color: 'text-sky-400',
    title: '大文件分片入湖与不可变训练集版本',
    desc: '客户端 SHA-256 秒传去重、断点续传、ffmpeg 短 GOP 转码、Events 子任务切片与不可变 Dataset Version Diff，训练复现 100% 可追溯。',
  },
  {
    icon: Search,
    color: 'text-fuchsia-400',
    title: 'VLM 关键帧语义质检与以文搜帧',
    desc: 'CPU 数值预检先筛异常窗，再以 1 FPS 关键帧拼图送 VLM，单条质检成本低于 ¥0.02；支持自然语言毫秒级定位「夹爪滑脱」「碰撞风险」帧并联动 3D 跳转。',
  },
  {
    icon: Sparkles,
    color: 'text-emerald-400',
    title: 'EpiCopilot 原生智能体与可观测性',
    desc: '原生 Function Calling 直接驱动前端 3D 视口跳转与异常关节高亮，内置离线规则降级与完整 Agent Trace P95 延迟、Token 与好评率监控。',
  },
  {
    icon: Cpu,
    color: 'text-amber-400',
    title: '多租户组织隔离与机器人机队资产',
    desc: 'Organization → Project → Device 三级隔离，支持机台在线心跳、RBAC 精细权限、Scoped API Keys（epi_live_...）与 SOC2/等保不可变审计日志 CSV 导出。',
  },
  {
    icon: HardDrive,
    color: 'text-cyan-400',
    title: 'BYOC 自有云存储与离线私有化交付',
    desc: '直连客户自有阿里云 OSS / AWS S3 / MinIO 桶，TB 级原始录包永不出客户 VPC；提供 K8s Helm Chart 与断网 HMAC-SHA256 离线 License 授权。',
  },
];

const PRICING_TIERS = [
  {
    name: 'Free 个人探索版',
    price: '¥0',
    unit: '/ 永久免费',
    highlight: false,
    desc: '适合机器人工程师与高校个人快速可视化本地数据',
    features: [
      '无限次浏览器本地拖拽直开 MCAP / Parquet / URDF',
      '1 个云端项目 · 10 GB 存储 · 2 席位',
      '50 次/月 EpiCopilot 与 VLM 语义质检',
      'Foxglove WebSocket 真机实时流连机',
    ],
    cta: '免费进入 Studio',
    action: 'studio' as const,
  },
  {
    name: 'Pro 研发专业版',
    price: '¥199',
    unit: '/ 席位 / 月',
    highlight: false,
    desc: '适合早期具身算法团队与高校科研实验室',
    features: [
      '无限项目 · 100 GB 存储 · 10 席位',
      '不可变数据集版本化、Diff 对比与 Python SDK',
      '500 次/月 VLM 语义质检与自然语言以文搜帧',
      '团队共享 Dockview Layout 模板与 Events 切片',
    ],
    cta: '自助开通 Pro',
    action: 'billing' as const,
  },
  {
    name: 'Team 数采团队版',
    price: '¥499',
    unit: '/ 席位 / 月',
    highlight: true,
    desc: '数采基地与成长期具身智能企业的主力生产版本',
    features: [
      '1 TB 云存储起 · 50 席位 · 无限机台接入',
      'RBAC 审批流 + SOC2/等保合规审计 CSV 导出',
      'Scoped API Keys + 5,000 次/月 VLM 视觉质检',
      'BYOC 自有阿里云 OSS / AWS S3 / MinIO 桶挂载',
    ],
    cta: '升级 Team 商业版',
    action: 'billing' as const,
  },
  {
    name: 'Enterprise 私有化企业版',
    price: '¥250,000+',
    unit: '/ 年',
    highlight: false,
    desc: '面向头部人形机器人与工业具身主机厂的专属交付',
    features: [
      'K8s Helm / Docker 全量断网私有化部署（离线 License）',
      '企业 OIDC / SAML / 飞书 / 钉钉单点登录',
      '私有 VLM 视觉质检集群 + 无限机队规模',
      '99.9% SLA 专属架构师响应与定制格式插件',
    ],
    cta: '激活离线 License',
    action: 'billing' as const,
  },
];

export function ProductLandingView({
  onEnterStudio,
  onOpenSignup,
  onOpenEnterpriseBilling,
  onOpenLocalSource,
}: ProductLandingViewProps) {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  return (
    <div className="h-screen w-screen overflow-y-auto bg-surface-950 text-zinc-100 selection:bg-violet-500/30">
      {/* Sticky Commercial Header */}
      <nav className="sticky top-0 z-50 bg-surface-900/90 backdrop-blur-md border-b border-surface-700">
        <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shadow-lg shadow-violet-600/30">
              <Box className="w-4 h-4 text-white" />
            </div>
            <span className="font-semibold tracking-tight text-sm text-zinc-100">EpiScope</span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
              2.0 Enterprise
            </span>
          </div>

          <div className="hidden md:flex items-center gap-6 text-xs text-zinc-400">
            <a href="#capabilities" className="hover:text-zinc-100 transition-colors">
              核心能力
            </a>
            <a href="#sdk" className="hover:text-zinc-100 transition-colors">
              Python SDK &amp; CLI
            </a>
            <a href="#pricing" className="hover:text-zinc-100 transition-colors">
              商业定价
            </a>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-surface-850 hover:bg-surface-800 border border-surface-700 text-xs text-zinc-200 transition-colors"
            >
              {theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-violet-500" />
              )}
              <span>{theme === 'dark' ? '亮色' : '暗色'}</span>
            </button>
            <button
              type="button"
              onClick={onOpenSignup}
              className="px-3 py-1.5 rounded-md bg-surface-900 hover:bg-surface-800 border border-surface-700 text-xs text-zinc-200 transition-colors"
            >
              注册企业租户
            </button>
            <button
              type="button"
              onClick={onEnterStudio}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-violet-600 hover:bg-violet-500 text-xs font-medium text-white shadow-lg shadow-violet-600/25 transition-colors"
            >
              <span>进入 3D Studio</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </nav>

      {/* Hero Section */}
      <section className="relative overflow-hidden border-b border-surface-800/80">
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(ellipse 65% 45% at 50% 0%, rgba(139, 92, 246, 0.20), transparent 70%)',
          }}
        />
        <div className="max-w-7xl mx-auto px-6 py-20 md:py-24 relative text-center space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-violet-500/10 border border-violet-500/30 text-[11px] text-violet-200">
            <Zap className="w-3.5 h-3.5 text-violet-400" />
            <span>对标 Foxglove 与 Rerun · 专为具身智能（Embodied AI）与 VLA 数据闭环打造</span>
          </div>

          <h1 className="text-3xl md:text-5xl font-bold tracking-tight text-zinc-100 max-w-4xl mx-auto leading-tight">
            让每一条机器人遥操作轨迹，
            <br />
            <span className="bg-gradient-to-r from-violet-400 via-fuchsia-400 to-sky-400 bg-clip-text text-transparent">
              都成为可复现的高质量 VLA 训练资产
            </span>
          </h1>

          <p className="text-sm md:text-base text-zinc-400 max-w-2xl mx-auto leading-relaxed">
            集成 60 FPS 多模态 3D 运动学与点云工作台、大文件分片入湖、VLM 视觉语义质检、自然语言以文搜帧与 BYOC 企业私有化部署。零上传拖入本地{' '}
            <code className="text-violet-300">.mcap / .parquet / .urdf</code> 即可体验。
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onEnterStudio}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-sm font-semibold text-white shadow-xl shadow-violet-600/30 transition-all"
            >
              <span>立即启动 3D Studio 工作台</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onOpenLocalSource}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-surface-900 hover:bg-surface-800 border border-surface-700 text-sm font-medium text-zinc-200 transition-colors"
            >
              <span>零上传打开本地 MCAP / Parquet</span>
            </button>
          </div>

          {/* Engineering Benchmark Metrics */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 max-w-4xl mx-auto pt-10">
            {[
              { val: '60 FPS', label: 'MasterClock 零高频重渲染' },
              { val: '< 16 ms', label: '3D / 曲线 / 多路视频同步误差' },
              { val: '< ¥0.02', label: '单条 Episode VLM 拼图质检成本' },
              { val: '100% BYOC', label: '原始录包永不出客户私有 VPC' },
            ].map((stat) => (
              <div
                key={stat.label}
                className="p-4 rounded-lg bg-surface-900/70 border border-surface-800 text-center"
              >
                <div className="text-xl md:text-2xl font-mono font-bold text-zinc-100">{stat.val}</div>
                <div className="text-[11px] text-zinc-400 mt-1">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Capabilities Grid */}
      <section id="capabilities" className="max-w-7xl mx-auto px-6 py-16 space-y-8">
        <div className="text-center space-y-2">
          <h2 className="text-2xl font-bold text-zinc-100">全栈企业级具身数据基础设施</h2>
          <p className="text-xs md:text-sm text-zinc-400">
            从数采机台边缘上传、人工与 VLM 双层质检，到 PyTorch / LeRobot 不可变训练版本拉取的一站式闭环
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {CAPABILITIES.map((cap) => {
            const Icon = cap.icon;
            return (
              <div
                key={cap.title}
                className="p-5 rounded-xl bg-surface-900/60 border border-surface-800 hover:border-violet-500/40 transition-colors space-y-2.5"
              >
                <div className="w-9 h-9 rounded-lg bg-surface-950 border border-surface-700 flex items-center justify-center">
                  <Icon className={`w-4.5 h-4.5 ${cap.color}`} />
                </div>
                <h3 className="text-sm font-semibold text-zinc-100">{cap.title}</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">{cap.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Developer SDK & CLI */}
      <section id="sdk" className="border-y border-surface-800/80 bg-surface-950/60">
        <div className="max-w-7xl mx-auto px-6 py-14 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-5 space-y-3">
            <div className="inline-flex items-center gap-1.5 text-xs font-mono text-emerald-400">
              <Terminal className="w-4 h-4" />
              <span>episcope-sdk v2.0</span>
            </div>
            <h2 className="text-2xl font-bold text-zinc-100">
              两行 Python 代码，直连算法训练集群与边缘采数机台
            </h2>
            <p className="text-xs md:text-sm text-zinc-400 leading-relaxed">
              内置官方 Python SDK 与 <code className="text-zinc-200">episcope</code> CLI 命令行工具，支持 Scoped API Key 鉴权、大文件分片断点续传、SHA-256 不可变版本拉取及自然语言语义搜帧。
            </p>
          </div>

          <div className="lg:col-span-7 rounded-xl bg-surface-900 border border-surface-700 overflow-hidden shadow-2xl">
            <div className="px-4 py-2 bg-surface-850 border-b border-surface-700 flex items-center gap-2 text-[11px] font-mono text-zinc-400">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500/70" />
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500/70" />
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/70" />
              <span className="ml-2">train_vla_pipeline.py &amp; episcope-cli</span>
            </div>
            <pre className="p-4 text-xs font-mono text-zinc-200 overflow-x-auto leading-relaxed">
{`# 1. 边缘数采机台命令行一键分片上传 & 自然语言语义搜帧
$ episcope upload ./teleop_ep042.parquet --api-key epi_live_xxxx
$ episcope search "夹爪滑脱或速度突变碰撞" --top-k 5

# 2. PyTorch / LeRobot 训练脚本拉取审核通过的不可变数据集版本
from episcope import EpiScopeClient

client = EpiScopeClient("https://api.episcope.dev", api_key="epi_live_xxxx")
ds = client.load_dataset_version("v1.0-clean")  # 强校验 SHA-256 Manifest
ds.download_to_dir("./datasets/franka_clean")`}
            </pre>
          </div>
        </div>
      </section>

      {/* Commercial Pricing Matrix */}
      <section id="pricing" className="max-w-7xl mx-auto px-6 py-16 space-y-8">
        <div className="text-center space-y-2">
          <h2 className="text-2xl font-bold text-zinc-100">透明可预测的商业定价体系</h2>
          <p className="text-xs md:text-sm text-zinc-400">
            个人本地拖拽永久免费；团队按席位自助订阅（支持支付宝 / 微信 / Stripe），主机厂支持 K8s 私有化年费授权
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {PRICING_TIERS.map((tier) => (
            <div
              key={tier.name}
              className={`p-5 rounded-xl border flex flex-col justify-between gap-5 ${
                tier.highlight
                  ? 'bg-violet-500/10 border-violet-500/60 shadow-2xl shadow-violet-950/40'
                  : 'bg-surface-900/60 border-surface-800'
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-zinc-100">{tier.name}</span>
                  {tier.highlight && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-violet-500 text-white font-medium">
                      主力推荐
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-2xl font-mono font-bold text-zinc-100">{tier.price}</span>
                  <span className="text-xs text-zinc-400 ml-1">{tier.unit}</span>
                </div>
                <p className="text-[11.5px] text-zinc-400">{tier.desc}</p>
                <ul className="space-y-2 pt-3 border-t border-surface-800">
                  {tier.features.map((feat) => (
                    <li key={feat} className="text-xs text-zinc-300 flex items-start gap-2">
                      <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={tier.action === 'studio' ? onEnterStudio : onOpenEnterpriseBilling}
                className={`w-full py-2 rounded-lg text-xs font-semibold transition-colors ${
                  tier.highlight
                    ? 'bg-violet-600 hover:bg-violet-500 text-white'
                    : 'bg-surface-850 hover:bg-surface-800 border border-surface-700 text-zinc-100'
                }`}
              >
                {tier.cta}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-surface-800 py-8 px-6 text-center text-xs text-zinc-500">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-violet-400" />
            <span>EpiScope 2.0 Enterprise · 具身智能数据运营与 3D 多模态可视化平台</span>
          </div>
          <button
            type="button"
            onClick={onEnterStudio}
            className="text-violet-400 hover:text-violet-300 font-medium"
          >
            返回 3D Studio 工作台 →
          </button>
        </div>
      </footer>
    </div>
  );
}
