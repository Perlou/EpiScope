import { expect, test, type Page } from '@playwright/test';

async function attachErrorCollector(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  return errors;
}

test.describe('EpiScope 2.1 — Full-Stack Browser E2E Suite', () => {
  test('1. Commercial Landing Portal -> Enter 3D Studio & Light/Dark Theme Switch', async ({
    page,
  }) => {
    const errors = await attachErrorCollector(page);

    await page.goto('/?view=landing');
    await expect(page.getByText('Free 个人探索版')).toBeVisible();
    await expect(page.getByText('Enterprise 私有化企业版')).toBeVisible();

    // Enter Studio workspace
    await page.getByRole('button', { name: /立即进入 Studio|免费进入 Studio|进入 Studio/i }).first().click();

    // Verify core Studio header & online API connection
    await expect(page.getByRole('button', { name: '打开数据源' })).toBeVisible();
    await expect(page.getByRole('button', { name: '在线云端' })).toBeVisible();

    // Verify expanded multi-dataset catalog selector (6 datasets / 24 seeded episodes)
    await expect(page.getByText(/全部数据集（\d+ 个）/)).toBeAttached();

    // Toggle Dark -> Light -> Dark theme and verify <html class="dark|light">
    const html = page.locator('html');
    await expect(html).toHaveClass(/\bdark\b/);
    await page.getByRole('button', { name: '亮色' }).click();
    await expect(html).toHaveClass(/\blight\b/);
    await page.getByRole('button', { name: '暗色' }).click();
    await expect(html).toHaveClass(/\bdark\b/);

    expect(errors).toEqual([]);
  });

  test('2. Local Zero-Upload ROS 2 CDR Sample MCAP Playback in 3D Studio', async ({ page }) => {
    const errors = await attachErrorCollector(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '打开数据源' })).toBeVisible();

    await page.getByRole('button', { name: '打开数据源' }).click();
    await page.getByRole('button', { name: '加载示例 MCAP' }).click();

    // TopHeader data source pill should reflect loaded local MCAP
    await expect(
      page.getByRole('button', { name: /franka_teleop_sample\.mcap/ }),
    ).toBeVisible();

    // Verify 3D WebGL canvas is mounted with non-zero dimensions
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(100);
    expect(box!.height).toBeGreaterThan(100);

    expect(errors).toEqual([]);
  });

  test('3. Live ROS 2 Foxglove WebSocket Stream + Lossless Live MCAP Recording Bar', async ({
    page,
  }) => {
    const errors = await attachErrorCollector(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '打开数据源' })).toBeVisible();

    // Connect to local ROS 2 CDR Foxglove WebSocket simulator (or browser simulator fallback)
    await page.getByRole('button', { name: '打开数据源' }).click();
    await page.getByRole('button', { name: /真机实时流/ }).click();

    const connectBtn = page.getByRole('button', { name: '连接真机' });
    await connectBtn.click();

    // Wait briefly for live pill (if ws://127.0.0.1:8765 is running) or fall back to browser sim
    const livePill = page.getByText('LIVE 实时流');
    const connected = await livePill
      .waitFor({ state: 'visible', timeout: 3500 })
      .then(() => true)
      .catch(() => false);
    if (!connected) {
      await page.getByRole('button', { name: '打开数据源' }).click();
      await page.getByRole('button', { name: /真机实时流/ }).click();
      await page.getByRole('button', { name: '启动模拟推流' }).click();
      await expect(livePill).toBeVisible();
    }

    // Start lossless MCAP live recording, capture for ~1.2s, then stop
    await page.getByRole('button', { name: '录制 MCAP' }).click();
    const recBtn = page.getByRole('button', { name: /REC \d+\.\ds/ });
    await expect(recBtn).toBeVisible();
    await page.waitForTimeout(1200);
    await recBtn.click();

    // Verify post-recording floating bar with Download / Replay / Cloud Ingest actions
    await expect(page.getByText('实时录包已封装完成（ROS 2 MCAP）')).toBeVisible();
    await expect(page.getByRole('button', { name: '下载 .mcap' })).toBeVisible();
    await expect(page.getByRole('button', { name: '立即回放' })).toBeVisible();
    await expect(page.getByRole('button', { name: '一键入湖云端' })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('4. QA Analytics Dashboard, Enterprise Console & Live AI Quota Increment via Copilot', async ({
    page,
  }) => {
    const errors = await attachErrorCollector(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '在线云端' })).toBeVisible();

    // 4a. Check live AI quota pill in TopHeader
    const quotaBtn = page.getByRole('button', { name: /^AI \d+\/\d+$/ });
    await expect(quotaBtn).toBeVisible();
    const beforeText = (await quotaBtn.textContent()) ?? '';
    const beforeMatch = beforeText.match(/AI (\d+)\/(\d+)/);
    expect(beforeMatch).not.toBeNull();
    const beforeUsed = Number(beforeMatch![1]);

    // 4b. Open QA Analytics Dashboard modal via simplified 「工作台工具」 menu
    await page.getByRole('button', { name: '工作台工具' }).click();
    await page.getByRole('button', { name: /质检看板/ }).click();
    await expect(page.getByText('数据质检运营统计看板（QA Analytics）')).toBeVisible();
    await expect(page.getByText('组织轨迹总量')).toBeVisible();
    await expect(page.getByText('质检良品率')).toBeVisible();
    await expect(page.getByText('按机器人机型统计')).toBeVisible();
    await page.getByRole('button', { name: '关闭质检看板' }).click();

    // 4c. Open Enterprise Console modal via simplified 「工作台工具」 menu
    await page.getByRole('button', { name: '工作台工具' }).click();
    await page.getByRole('button', { name: /企业中心/ }).click();
    await expect(page.getByText('企业控制中心 · 租户、机队与商业计费')).toBeVisible();
    await page.getByRole('button', { name: '关闭企业中心' }).click();

    // 4d. Switch to EpiCopilot tab (in right Dockview group), send a prompt, verify quota +1
    const copilotTab = page.getByText('EpiCopilot').first();
    if (await copilotTab.isVisible()) {
      await copilotTab.click();
    }
    const quickPromptBtn = page.getByRole('button', { name: '列出掉帧最严重的 3 条待复核轨迹' });
    await expect(quickPromptBtn).toBeVisible();
    await quickPromptBtn.click();

    // Wait for live TopHeader AI quota counter to increment by +1
    await expect
      .poll(
        async () => {
          const txt = (await quotaBtn.textContent()) ?? '';
          const m = txt.match(/AI (\d+)\/(\d+)/);
          return m ? Number(m[1]) : -1;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThanOrEqual(beforeUsed + 1);

    expect(errors).toEqual([]);
  });

  test('5. HuggingFace Open Datasets Tab + ALOHA 14-DoF Bimanual 3D URDF & Real Range Video', async ({
    page,
  }) => {
    const errors = await attachErrorCollector(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '在线云端' })).toBeVisible();

    // 5a. Open Data Source -> HuggingFace Open Datasets tab and verify curated LeRobot presets load
    await page.getByRole('button', { name: '打开数据源' }).click();
    await page.getByRole('button', { name: /开源数据集/ }).click();
    await expect(page.getByText('ALOHA 双臂精密插孔（人工遥操）')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText('lerobot/pusht')).toBeVisible();
    await page.locator('.fixed button').filter({ has: page.locator('svg.lucide-x') }).first().click();

    // 5b. Filter dataset dropdown to ALOHA 14-DoF dataset (present both in seed & HF imports)
    const datasetSelect = page.locator('select').filter({ hasText: /全部数据集/ }).first();
    await expect(datasetSelect).toBeVisible();
    await datasetSelect.selectOption('aloha/bimanual_towel_fold');

    // Click flagship ALOHA 14-DoF episode EP-2026-0009 (carries real MP4 videos + 14-DoF URDF)
    await page.getByRole('button', { name: /EP-2026-0009/ }).click();

    // Verify compact 14-DoF arm group pills + real <video> + 3D canvas with zero errors
    await expect(page.getByRole('button', { name: '左臂', exact: true })).toBeVisible({
      timeout: 8_000,
    });
    await expect(page.getByRole('button', { name: '右臂', exact: true })).toBeVisible();
    await expect(page.locator('video').first()).toBeVisible({ timeout: 10_000 });
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(100);

    // 5c. Switch to Unitree G1 17-DoF Humanoid dataset and verify Torso/Arms pills + 3D URDF
    await datasetSelect.selectOption('unitree_g1/humanoid_box_handover');
    await page.getByRole('button', { name: /EP-2026-0029/ }).click();
    await expect(page.getByRole('button', { name: '躯干', exact: true })).toBeVisible({
      timeout: 8_000,
    });
    await expect(page.locator('video').first()).toBeVisible({ timeout: 10_000 });
    await expect(canvas).toBeVisible();

    expect(errors).toEqual([]);
  });
});
