import React, { useState } from 'react';
import { ArrowLeft, Bot, Check, Copy } from 'lucide-react';
import { useMealDirect } from '../store';
import { AppShell, GlassPanel } from './CommonUI';
import { MEALDIRECT_MCP_URL } from '../utils/aiConnect';

const GUIDES: { app: string; steps: string[] }[] = [
  {
    app: 'ChatGPT',
    steps: [
      'Open Settings → Apps & Connectors (turn on Developer mode under Advanced if you do not see “Create”).',
      'Choose Create, name it MealDirect, paste the link above, and pick OAuth.',
      'Sign in to MealDirect when asked and tap Allow.'
    ]
  },
  {
    app: 'Claude',
    steps: [
      'Open Settings → Connectors → Add custom connector.',
      'Name it MealDirect and paste the link above.',
      'Tap Connect, sign in to MealDirect and tap Allow.'
    ]
  },
  {
    app: 'Other AI apps',
    steps: ['Any assistant that supports MCP connectors works: add the link above as a remote server.']
  }
];

const EXAMPLES = [
  '“What can I get for lunch today under ₦2,000?”',
  '“Order my usual jollof from Mama Put to Queens Hall, room B12, pay from my wallet.”',
  '“Where is my order?”'
];

export const AiAssistantsView: React.FC = () => {
  const { navigateTo } = useMealDirect();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(MEALDIRECT_MCP_URL);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <AppShell activeTab="profile">
      <div className="max-w-2xl mx-auto pb-8">
        <button
          onClick={() => navigateTo('/profile')}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-strong mb-4 cursor-pointer hover:underline"
          id="ai_back"
        >
          <ArrowLeft className="w-4 h-4" /> Back to profile
        </button>

        <h1 className="font-display font-bold text-xl text-emerald-strong mb-1 flex items-center gap-2">
          <Bot className="w-5 h-5 text-emerald-deep" /> Order with ChatGPT or Claude
        </h1>
        <p className="text-xs text-muted-grey mb-5 leading-relaxed">
          Connect MealDirect to the AI assistant you already chat with. Ask for food in plain words; it
          shows you the menu and price, and orders only after you say yes.
        </p>

        <div className="space-y-5">
          <GlassPanel className="p-6">
            <h3 className="font-display font-bold text-sm text-emerald-strong mb-2">Your connector link</h3>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-lg bg-emerald-deep/5 border border-emerald-deep/15 px-3 py-2 text-xs text-emerald-strong">
                {MEALDIRECT_MCP_URL}
              </code>
              <button
                onClick={copy}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-emerald-deep text-white text-xs font-bold cursor-pointer"
                id="ai_copy_link"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </GlassPanel>

          {GUIDES.map((guide) => (
            <GlassPanel key={guide.app} className="p-6">
              <h3 className="font-display font-bold text-sm text-emerald-strong mb-2">{guide.app}</h3>
              <ol className="text-xs text-muted-grey space-y-1.5 list-decimal pl-4 leading-relaxed">
                {guide.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </GlassPanel>
          ))}

          <GlassPanel className="p-6">
            <h3 className="font-display font-bold text-sm text-emerald-strong mb-2">Try saying</h3>
            <ul className="text-xs text-muted-grey space-y-1.5">
              {EXAMPLES.map((example) => (
                <li key={example}>{example}</li>
              ))}
            </ul>
          </GlassPanel>
        </div>
      </div>
    </AppShell>
  );
};
