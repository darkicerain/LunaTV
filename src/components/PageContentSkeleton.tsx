/**
 * 通用的页面内容骨架。
 *
 * 用于 loading.tsx 的即时加载状态：只画骨架，不请求任何外部资源，
 * 保证切换路由时立刻有可视反馈。
 */
const PageContentSkeleton = () => {
  return (
    <div className='w-full' aria-busy='true' aria-live='polite'>
      <div className='mb-6 h-7 w-40 rounded-lg bg-gray-200 animate-pulse dark:bg-gray-800'></div>
      <div className='mb-6 h-11 w-full max-w-xl rounded-xl bg-gray-200 animate-pulse dark:bg-gray-800'></div>
      <div className='grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6'>
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className='w-full'>
            <div className='aspect-[2/3] w-full rounded-lg bg-gray-200 animate-pulse dark:bg-gray-800'></div>
            <div className='mt-2 h-4 w-3/4 rounded bg-gray-200 animate-pulse dark:bg-gray-800'></div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default PageContentSkeleton;
