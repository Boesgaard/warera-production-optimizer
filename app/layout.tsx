import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
 title: 'Production Bureau · WarEra Workforce Optimizer',
 description: 'Find a more profitable setup for your WarEra companies. Compare employee traits, team assignments, production recipes and costs.',
 icons: {icon:'/favicon.svg'},
};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>}
