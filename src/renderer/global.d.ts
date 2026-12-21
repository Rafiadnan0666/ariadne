import type {
  ContextSelection,
  ExtractionBatchResult,
  PickerState,
  PreviewResult,
  QAAnswer,
} from '../context/types'
import type {
  AccountProfileDTO,
  AccountsStateDTO,
  AppInfoDTO,
  AppSettingsDTO,
  BookmarkDTO,
  DownloadDTO,
  GoogleIdentityDTO,
  HistoryEntryDTO,
  InstalledExtensionDTO,
  ModelInfoDTO,
  PersonalityNoteDTO,
  ProviderConfigDTO,
  ResearchPaper,
  ResearchSession,
  ResearchState,
  SearchEngineDTO,
  StreamChunkDTO,
  TabDTO,
  ViewLayoutEntryDTO,
  WindowSummaryDTO,
} from './types'

export {}

declare global {
  interface Window {
    electronAPI: {
      tab: {
        create: (url?: string) => Promise<string>
        close: (id: string) => Promise<string | null>
        setActive: (id: string) => Promise<void>
        getAll: () => Promise<TabDTO[]>
        navigate: (id: string, url: string) => Promise<void>
        setBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>
        setViewLayout: (layout: ViewLayoutEntryDTO[]) => Promise<void>
        setOverlay: (hidden: boolean) => Promise<void>
        focus: () => Promise<void>
        getSelection: () => Promise<string>
        showContextMenu: (id: string, x: number, y: number) => Promise<void>
        detach: (id: string) => Promise<number | null>
        moveToWindow: (id: string, targetWindowId: number) => Promise<{ success: boolean; error?: string }>
        back: () => Promise<void>
        forward: () => Promise<void>
        reload: () => Promise<void>
        stop: () => Promise<void>
        forceReload: () => Promise<void>
        devtools: () => Promise<void>
        duplicate: (id: string) => Promise<string | null>
        pin: (id: string) => Promise<boolean>
        mute: (id: string) => Promise<boolean>
        reorder: (fromIndex: number, toIndex: number) => Promise<void>
        reopenClosed: () => Promise<string | null>
        getClosed: () => Promise<Array<{ id: string; url: string; title: string }>>
        setZoom: (id: string, factor: number) => Promise<void>
        getZoom: (id: string) => Promise<number>
        findInPage: (
          id: string,
          text: string,
          options?: { forward?: boolean; findNext?: boolean }
        ) => Promise<{ requestId: number; activeMatchOrdinal: number; matches: number }>
        stopFinding: (id: string, action: 'clear' | 'keep' | 'activate') => Promise<void>
        print: (id: string) => Promise<void>
        viewSource: (id: string) => Promise<string | null>
        fullscreen: () => Promise<void>
      }
      downloads: {
        get: () => Promise<DownloadDTO[]>
        pause: (id: string) => Promise<boolean>
        resume: (id: string) => Promise<boolean>
        cancel: (id: string) => Promise<boolean>
        remove: (id: string) => Promise<void>
        open: (id: string) => Promise<void>
        showInFolder: (id: string) => Promise<void>
        retry: (id: string) => Promise<boolean>
        clear: () => Promise<void>
        getPath: () => Promise<string>
        setPath: (directory: string) => Promise<void>
      }
      settings: {
        get: () => Promise<AppSettingsDTO & { searchEngines: SearchEngineDTO[] }>
        set: (patch: Partial<AppSettingsDTO>) => Promise<AppSettingsDTO>
      }
      extensions: {
        load: (path: string) => Promise<{ success: boolean; extension?: InstalledExtensionDTO; error?: string }>
        choose: () => Promise<{
          success: boolean
          canceled?: boolean
          extension?: InstalledExtensionDTO
          error?: string
        }>
        choosePackage: () => Promise<{
          success: boolean
          canceled?: boolean
          extension?: InstalledExtensionDTO
          error?: string
        }>
        installPackage: (filePath: string) => Promise<{
          success: boolean
          extension?: InstalledExtensionDTO
          error?: string
        }>
        cwsSearch: (query: string) => Promise<Array<{ id: string; name: string; description: string; icon: string; rating: number; userCount: number; category: string }>>
        cwsDetail: (extensionId: string) => Promise<{ id: string; name: string; version: string; description: string; detailedDescription: string; icon: string; images: string[]; rating: number; userCount: number; category: string; developerName: string; website?: string; homepage?: string; manifestVersion: number; size: number; crxUrl: string; permissions: string[] } | null>
        cwsInstall: (extensionId: string) => Promise<{ success: boolean; extension?: InstalledExtensionDTO; error?: string }>
        openPopup: (id: string) => Promise<{ success: boolean; windowId: number }>
        openOptions: (id: string) => Promise<{ success: boolean; windowId: number }>
        reload: (id: string) => Promise<{ success: boolean; error?: string }>
        unload: (id: string) => Promise<{ success: boolean; error?: string }>
        list: () => Promise<InstalledExtensionDTO[]>
      }
      accounts: {
        getState: () => Promise<AccountsStateDTO>
        check: () => Promise<{ state: AccountsStateDTO; appliedEmail: string | null }>
        setAutoApply: (enabled: boolean) => Promise<AccountsStateDTO>
        saveCurrent: (
          email: string,
          name?: string
        ) => Promise<{ success: boolean; state?: AccountsStateDTO; error?: string }>
        apply: (email: string) => Promise<{ success: boolean; state?: AccountsStateDTO; error?: string }>
        forget: (email: string) => Promise<AccountsStateDTO>
        addManual: (
          email: string,
          name?: string
        ) => Promise<{ success: boolean; state?: AccountsStateDTO; error?: string }>
        createProfileWindow: (email: string) => Promise<{ success: boolean; windowId?: number; error?: string }>
      }
      history: {
        get: () => Promise<HistoryEntryDTO[]>
        add: (url: string, title: string) => Promise<void>
        remove: (id: number) => Promise<void>
        clear: (options?: { since?: number }) => Promise<void>
      }
      bookmarks: {
        get: () => Promise<BookmarkDTO[]>
        add: (bookmark: { title: string; url: string; folderId?: string }) => Promise<BookmarkDTO>
        addFolder: (title: string, parentId?: string) => Promise<BookmarkDTO>
        update: (id: string, updates: { title?: string; url?: string; folderId?: string | null }) => Promise<BookmarkDTO | null>
        remove: (id: string) => Promise<void>
        move: (id: string, parentId: string, index?: number) => Promise<BookmarkDTO | null>
        import: (html: string) => Promise<{ imported: number }>
        export: () => Promise<string>
      }
      permissions: {
        respond: (id: string, decision: 'grant' | 'deny', remember: boolean) => Promise<boolean>
        getDecisions: () => Promise<Record<string, 'grant' | 'deny'>>
        clear: (origin?: string) => Promise<void>
      }
      window: {
        create: (options?: { private?: boolean; url?: string; partition?: string; profileEmail?: string }) => Promise<number>
        createProfile: (email: string) => Promise<{ success: boolean; windowId?: number; error?: string }>
        close: () => Promise<void>
        minimize: () => Promise<void>
        maximize: () => Promise<void>
        isMaximized: () => Promise<boolean>
        getInfo: () => Promise<{ id: number; isPrivate: boolean; partition: string }>
        list: () => Promise<WindowSummaryDTO[]>
        mergeInto: (targetWindowId: number) => Promise<{ success: boolean; error?: string }>
      }
      ai: {
        getConfig: () => Promise<any>
        updateConfig: (updates: any) => Promise<any>
        getProviders: () => Promise<ProviderConfigDTO[]>
        addProvider: (config: any, apiKeys?: string[]) => Promise<any>
        removeProvider: (id: string) => Promise<any>
        testProvider: (id: string, apiKeys?: string[]) => Promise<{ success: boolean; error?: string }>
        setApiKeys: (providerId: string, apiKeys: string[]) => Promise<any>
        addApiKey: (providerId: string, apiKey: string) => Promise<any>
        removeApiKey: (providerId: string, keyIndex: number) => Promise<any>
        getMaskedKeys: (providerId: string) => Promise<string[]>
        getKeyCount: (providerId: string) => Promise<number>
        getModels: () => Promise<ModelInfoDTO[]>
        getModelsForProvider: (providerId: string) => Promise<ModelInfoDTO[]>
        getModelSlots: () => Promise<Record<string, string>>
        setModelSlot: (slot: string, modelId: string) => Promise<any>
        getModelSlot: (slot: string) => Promise<string>
        getModelForSlot: (slot: string) => Promise<ModelInfoDTO | null>
        getProviderTypes: () => Promise<string[]>
        discoverModels: (type: string, baseUrl: string, apiKey?: string) => Promise<ModelInfoDTO[]>
        addProviderAuto: (params: { type: string; name: string; baseUrl: string; apiKey?: string }) => Promise<any>
        getSystemPrompt: () => Promise<string>
        setSystemPrompt: (prompt: string) => Promise<any>
        chatComplete: (request: any) => Promise<any>
        chatStream: (request: any, requestId: string) => Promise<any>
        cancelChat: (runId?: string) => Promise<void>
        onStreamChunk: (callback: (payload: { requestId: string; chunk: StreamChunkDTO }) => void) => () => void
        extractPage: (tabId: string) => Promise<any>
        getTabsContext: (tabIds: string[]) => Promise<string>
        contextRetrieve: (query: string, tabIds?: string[], chatSessionId?: string) => Promise<any>
        contextFormat: (query: string, tabIds?: string[], chatSessionId?: string) => Promise<string>
        ragContext: (
          query: string,
          tabIds?: string[],
          chatSessionId?: string
        ) => Promise<{ context: string; sources: Array<{ tabId: string; title: string; url: string }>; totalChunks: number }>
        contextIngest: (tabId: string, chatSessionId?: string) => Promise<void>
        getUsage: (providerId?: string, since?: number) => Promise<any[]>
        getTotalUsage: (since?: number) => Promise<any>
        getAgentTools: () => Promise<any[]>
        runAgent: (request: any, context: { tabId: string; windowId?: number; runId?: string; chatSessionId?: string }) => Promise<any>
        executeAgentTools: (toolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>, context: { tabId: string; windowId?: number; chatSessionId?: string }) => Promise<any>
        onAgentStep: (
          callback: (step: {
            type: 'plan' | 'execute' | 'observe'
            content: string
            plan?: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>
            runId?: string
          }) => void
        ) => () => void
        onAgentToolCall: (
          callback: (payload: {
            toolCall: any
            preview: string
            requiresApproval: boolean
            origin?: string
            runId?: string
          }) => void
        ) => () => void
        onAgentToolResult: (
          callback: (payload: {
            toolCall: any
            result: { success: boolean; result?: unknown; error?: string }
            runId?: string
          }) => void
        ) => () => void
        onAgentHandoff: (
          callback: (payload: {
            kind: string
            label?: string
            reason: string
            selector?: string
            rect?: { x: number; y: number; width: number; height: number }
            tabId?: string
            url?: string
            runId?: string
          }) => void
        ) => () => void
        onAgentSwarm: (callback: (event: any) => void) => () => void
        approveTool: (
          toolCallId: string,
          approved: boolean,
          remember?: boolean,
          origin?: string,
          tool?: string
        ) => Promise<any>
        getToolApprovalDecisions: () => Promise<Record<string, boolean>>
        clearToolApprovals: (origin?: string, tool?: string) => Promise<any>
        detachSidebar: () => Promise<{ success: boolean }>
        reattachSidebar: () => Promise<{ success: boolean }>
        getDetachedContext: () => Promise<{ tab: TabDTO | null; isPrivate: boolean }>
        openDetachedTab: (tabId: string) => Promise<void>
        openDetachedSettings: () => Promise<void>
        // Chat history persistence
        listChatSessions: () => Promise<import('../shared/sessions').ChatSessionSummary[]>
        getChatSessionState: () => Promise<any>
        getChatSession: (sessionId: string) => Promise<any>
        createChatSession: (input?: any) => Promise<any>
        saveChatSession: (session: any) => Promise<any>
        deleteChatSession: (sessionId: string) => Promise<any>
        setActiveChatSession: (sessionId: string | null) => Promise<any>
        renameChatSession: (sessionId: string, title: string) => Promise<any>
        linkChatSession: (payload: { chatSessionId: string; kind: 'research' | 'design' | 'docs'; artifactId: string }) => Promise<any>
        saveAttachment: (payload: { name?: string; type?: string; dataBase64: string }) => Promise<{ path: string; size: number }>
      }
      memory: {
        getConfig: () => Promise<any>
        setConfig: (patch: any) => Promise<any>
        check: () => Promise<any>
        getDiscardedTabs: () => Promise<any[]>
        isTabDiscarded: (tabId: string) => Promise<boolean>
        onStats: (callback: (stats: { totalMB: number; budgetMB: number; heapUsedMB: number }) => void) => () => void
      }
      context: {
        getState: () => Promise<PickerState>
        extract: (
          selection: ContextSelection,
          options?: { force?: boolean; selectedTextByTab?: Record<string, string> }
        ) => Promise<ExtractionBatchResult>
        preview: (question: string, tabIds?: string[], maxChunks?: number) => Promise<PreviewResult>
        ask: (payloadHash: string) => Promise<QAAnswer>
        setExclusions: (hosts: string[]) => Promise<PickerState>
        setPrivateSession: (enabled: boolean) => Promise<PickerState>
        clearPrivate: () => Promise<PickerState>
        clear: () => Promise<PickerState>
        removeItem: (itemId: string) => Promise<PickerState>
        removeTab: (tabId: string) => Promise<PickerState>
        getItemText: (itemId: string) => Promise<{ id: string; text: string; selectedText?: string } | null>
        screenshot: (tabId: string) => Promise<{
          dataUrl: string
          url: string
          title: string
          width: number
          height: number
          isPrivate: boolean
          timestamp: number
        } | null>
        markTabPrivate: (tabId: string, isPrivate: boolean) => Promise<PickerState>
      }
      app: {
        getInfo: () => Promise<AppInfoDTO>
        openExternal: (url: string) => Promise<void>
        clearBrowsingData: (options?: {
          history?: boolean
          cookies?: boolean
          cache?: boolean
          permissions?: boolean
        }) => Promise<boolean>
        chooseFolder: () => Promise<string | null>
      }
      document: {
        open: (filePath: string) => Promise<any>
        detectType: (filePath: string) => Promise<string>
      }
      searchEngine: {
        search: (query: string) => Promise<any>
        suggest: (query: string, engineId?: string) => Promise<string[]>
      }
      translate: {
        languages: () => Promise<Array<{ code: string; name: string }>>
        text: (text: string, target?: string) => Promise<{ text: string; detectedSource: string; target: string }>
        page: (tabId: string, target?: string) => Promise<{ translated: number; skipped: number; target: string }>
        restore: (tabId: string) => Promise<number>
        onProgress: (
          callback: (payload: { tabId: string; done: number; total: number; phase: string }) => void
        ) => () => void
      }
      research: {
        state: () => Promise<ResearchState>
        get: (sessionId?: string) => Promise<ResearchSession>
        createSession: (title: string, topic?: string, chatSessionId?: string | null) => Promise<ResearchSession>
        setActiveSession: (sessionId: string) => Promise<ResearchState>
        setChatSession: (sessionId: string, chatSessionId: string | null) => Promise<ResearchSession | null>
        deleteSession: (sessionId: string) => Promise<ResearchState>
        updateSession: (
          sessionId: string | undefined,
          patch: { title?: string; topic?: string; summary?: string; appendSummary?: string }
        ) => Promise<ResearchSession>
        addFinding: (
          sessionId: string | undefined,
          finding: { title: string; body: string; sourceIds?: string[] }
        ) => Promise<ResearchSession>
        updateFinding: (
          sessionId: string | undefined,
          findingId: string,
          patch: { title?: string; body?: string; sourceIds?: string[] }
        ) => Promise<ResearchSession>
        deleteFinding: (sessionId: string | undefined, findingId: string) => Promise<ResearchSession>
        addSource: (sessionId: string | undefined, source: any) => Promise<ResearchSession>
        updateSource: (sessionId: string | undefined, sourceId: string, patch: any) => Promise<ResearchSession>
        deleteSource: (sessionId: string | undefined, sourceId: string) => Promise<ResearchSession>
        createPaper: (sessionId: string | undefined, paper: any) => Promise<ResearchSession>
        updatePaper: (sessionId: string | undefined, paperId: string, patch: any) => Promise<ResearchSession>
        deletePaper: (sessionId: string | undefined, paperId: string) => Promise<ResearchSession>
        setActivePaper: (sessionId: string | undefined, paperId: string | null) => Promise<ResearchSession>
        context: (sessionId?: string) => Promise<string>
        exportDocx: (payload: {
          sessionId?: string
          target?: 'summary' | 'paper'
          paperId?: string
        }) => Promise<{ canceled: boolean; path?: string }>
        exportHtml: (payload: {
          sessionId?: string
          target?: 'summary' | 'paper'
          paperId?: string
        }) => Promise<{ canceled: boolean; path?: string }>
        exportPdf: (payload: {
          sessionId?: string
          target?: 'summary' | 'paper'
          paperId?: string
        }) => Promise<{ canceled: boolean; path?: string }>
        copyLink: (sessionId?: string) => Promise<{ link: string; copied: boolean }>
        createDoc: (payload: {
          sessionId?: string
          target?: 'summary' | 'paper'
          paperId?: string
          title?: string
        }) => Promise<import('../shared/docs').DocDocument>
        onUpdated: (callback: (state: ResearchState) => void) => () => void
      }
      design: {
        state: () => Promise<import('../shared/design').DesignState>
        get: (documentId?: string) => Promise<import('../shared/design').DesignDocument | null>
        create: (input?: { title?: string; width?: number; height?: number; chatSessionId?: string | null; researchSessionId?: string | null }) => Promise<import('../shared/design').DesignDocument>
        createTemplate: (prompt: string, title?: string, linkInput?: { chatSessionId?: string | null; researchSessionId?: string | null }) => Promise<import('../shared/design').DesignDocument>
        fromHtml: (payload: {
          html: string
          title?: string
          width?: number
          height?: number
          replaceId?: string
          chatSessionId?: string | null
          researchSessionId?: string | null
        }) => Promise<import('../shared/design').DesignDocument>
        apply: (
          documentId: string,
          operations: import('../shared/design').DesignOperation[]
        ) => Promise<import('../shared/design').DesignDocument | null>
        replace: (document: import('../shared/design').DesignDocument) => Promise<import('../shared/design').DesignDocument | null>
        setActive: (documentId: string) => Promise<import('../shared/design').DesignState>
        rename: (documentId: string, title: string) => Promise<import('../shared/design').DesignDocument | null>
        delete: (documentId: string) => Promise<import('../shared/design').DesignState>
        duplicate: (documentId: string) => Promise<import('../shared/design').DesignDocument | null>
        generate: (
          prompt: string,
          options?: {
            title?: string
            width?: number
            height?: number
            referenceImages?: string[]
            chatSessionId?: string | null
            researchSessionId?: string | null
          }
        ) => Promise<{
          document: import('../shared/design').DesignDocument
          engine: 'ai' | 'local'
          note?: string
        }>
        generatePage: (payload: {
          documentId: string
          prompt: string
          width?: number
          height?: number
          pageName?: string
          referenceImages?: string[]
        }) => Promise<{
          document: import('../shared/design').DesignDocument
          engine: 'ai' | 'local'
          pageId: string
        }>
        revise: (payload: {
          documentId: string
          instruction: string
          targetNodeIds?: string[]
          pageId?: string
          referenceImages?: string[]
        }) => Promise<{
          document: import('../shared/design').DesignDocument
          engine: 'ai'
          applied: number
        }>
        breakdown: (payload: { documentId: string; nodeId: string }) => Promise<{
          document: import('../shared/design').DesignDocument
          engine: 'ai'
          created: number
        }>
        saveImage: (payload: { dataUrl: string; title?: string }) => Promise<{ canceled: boolean; path?: string }>
        exportDesign: (payload: { documentId: string; format: 'png' | 'jpg' | 'pdf'; scale?: number; selectedFrameIds?: string[] }) => Promise<{ canceled: boolean; path?: string; paths?: string[]; title?: string }>
        exportPptx: (documentId: string) => Promise<{ path: string; format: 'pptx'; title: string }>
        imageGenerate: (payload: {
          prompt: string
          width?: number
          height?: number
          style?: string
          referenceImages?: string[]
          title?: string
        }) => Promise<{
          dataUrl: string
          width: number
          height: number
          engine: 'ai' | 'local'
          note?: string
        }>
        imageSearch: (payload: { query: string; count?: number }) => Promise<{
          results: Array<{
            id: string
            title: string
            url: string
            thumbnail: string
            width?: number
            height?: number
            creator?: string
            license?: string
            source?: string
            pageUrl?: string
          }>
        }>
        imageFetch: (payload: { url: string; name?: string }) => Promise<{
          dataUrl: string
          width: number
          height: number
          name: string
          mime?: string
        }>
        imageUpscale: (payload: {
          dataUrl?: string
          src?: string
          scale?: number
          sharpen?: boolean
          denoise?: boolean
        }) => Promise<{
          dataUrl: string
          width: number
          height: number
          scale: number
          note?: string
        }>
        onUpdated: (callback: (state: import('../shared/design').DesignState) => void) => () => void
      }
      docs: {
        state: () => Promise<import('../shared/docs').DocsState>
        get: (documentId?: string) => Promise<import('../shared/docs').DocDocument | null>
        create: (input?: {
          title?: string
          markdown?: string
          blocks?: Array<Partial<import('../shared/docs').DocBlock>>
          citations?: Array<Partial<import('../shared/docs').DocCitation>>
          page?: Partial<import('../shared/docs').DocPageSetup>
          template?: Partial<import('../shared/docs').DocTemplate> | null
          source?: 'blank' | 'docx' | 'ai' | 'template'
          chatSessionId?: string | null
          researchSessionId?: string | null
        }) => Promise<import('../shared/docs').DocDocument>
        apply: (
          documentId: string,
          operations: import('../shared/docs').DocOperation[]
        ) => Promise<import('../shared/docs').DocDocument | null>
        replace: (document: import('../shared/docs').DocDocument) => Promise<import('../shared/docs').DocDocument | null>
        setActive: (documentId: string) => Promise<import('../shared/docs').DocsState>
        delete: (documentId: string) => Promise<import('../shared/docs').DocsState>
        duplicate: (documentId: string) => Promise<import('../shared/docs').DocDocument | null>
        import: () => Promise<{
          canceled: boolean
          document?: import('../shared/docs').DocDocument
        }>
        importBuffer: (payload: { name: string; dataBase64: string }) => Promise<{
          canceled: boolean
          document?: import('../shared/docs').DocDocument
        }>
        importTemplate: (documentId?: string) => Promise<{
          canceled: boolean
          template?: import('../shared/docs').DocTemplate
          document?: import('../shared/docs').DocDocument
        }>
        export: (payload: { documentId?: string; title?: string }) => Promise<{ canceled: boolean; path?: string }>
        exportPptx: (documentId: string) => Promise<{ path: string; format: 'pptx'; title: string }>
        mirrorPath: (documentId: string) => Promise<string | null>
        openFolder: () => Promise<string>
        generate: (
          prompt: string,
          options?: {
            title?: string
            documentId?: string
            mode?: 'new' | 'edit'
            chatSessionId?: string | null
            researchSessionId?: string | null
          }
        ) => Promise<{
          document: import('../shared/docs').DocDocument
          engine: 'ai' | 'local'
          note?: string
        }>
        improveBlock: (payload: {
          documentId: string
          blockId: string
          instruction: string
        }) => Promise<{
          document: import('../shared/docs').DocDocument
          engine: 'ai'
          blockId: string
        }>
        saveOriginal: (documentId: string) => Promise<{ canceled: boolean; path?: string }>
        onUpdated: (callback: (state: import('../shared/docs').DocsState) => void) => () => void
      }
      collab: {
        host: (payload: {
          kind: 'design' | 'docs'
          documentId: string
        }) => Promise<import('../main/collab/hub').CollabInvite>
        invite: (payload?: { roomId?: string }) => Promise<import('../main/collab/hub').CollabInvite | null>
        stop: (payload?: { roomId?: string; kind?: 'design' | 'docs'; documentId?: string }) => Promise<{ success: boolean }>
        cursor: (payload: {
          kind?: 'design' | 'docs'
          documentId?: string
          x: number
          y: number
        }) => Promise<{ success: boolean }>
        onPresence: (callback: (event: import('../main/collab/hub').CollabPresenceEvent) => void) => () => void
        onStopped: (callback: (event?: import('../main/collab/hub').CollabRoomRef) => void) => () => void
      }
      personality: {
        list: () => Promise<PersonalityNoteDTO[]>
        read: (name: string) => Promise<PersonalityNoteDTO | null>
        save: (name: string, content: string) => Promise<PersonalityNoteDTO | null>
        create: (name: string, content?: string) => Promise<PersonalityNoteDTO | null>
        delete: (name: string) => Promise<boolean>
        context: () => Promise<string>
        openFolder: () => Promise<{ path: string }>
      }
      security: {
        checkUrl: (url: string) => Promise<{ safe: boolean; threatType?: string }>
        checkPassword: (password: string) => Promise<{ breached: boolean; count: number }>
        testDns: () => Promise<{ ok: boolean; millis: number; addresses?: string[]; provider: string; error?: string }>
        getStatus: () => Promise<{ feeds: number; urls: number; hosts: number; updatedAt: number | null; lastError?: string }>
        updateThreats: () => Promise<{ success: boolean; feeds?: number; urls?: number; hosts?: number; error?: string }>
        refreshAdBlock: () => Promise<{ success: boolean }>
        adblock: {
          getAllowlist: () => Promise<string[]>
          addAllowlistSite: (domain: string) => Promise<{ success: boolean }>
          removeAllowlistSite: (domain: string) => Promise<{ success: boolean }>
          downloadLists: () => Promise<{ success: boolean }>
        }
      }
      on: (channel: string, callback: (...args: any[]) => void) => () => void
      ready: () => Promise<unknown>
    }
  }
}
