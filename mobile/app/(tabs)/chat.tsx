import { useState, useRef, useCallback, useEffect } from 'react'
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import { fetch as expoFetch } from 'expo/fetch'
import { supabase } from '@/lib/supabase'
import { ChatStreamError, sendMobileChat } from '../../../src/lib/mobile-chat'
import { awaitChatOperation } from '../../../src/lib/chat-stream'
import { useAuthStore } from '@/store/auth'
import { COLORS, AI_MODELS } from '@/lib/constants'
import { hapticLight } from '@/lib/utils'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  complete: boolean
}

export default function ChatScreen() {
  const ownerId = useAuthStore(state => state.user?.id)
  return <AccountChat key={ownerId ?? 'signed-out'} ownerId={ownerId} />
}

function AccountChat({ ownerId }: { ownerId?: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [selectedModel, setSelectedModel] = useState<string>(AI_MODELS[0].id)
  const flatListRef = useRef<FlatList>(null)

  const conversationId = useRef<string | undefined>(undefined)
  const active = useRef<AbortController | null>(null)
  const nextId = useRef(0)
  const [notice, setNotice] = useState('')
  useEffect(() => () => {
    const pending = active.current
    active.current = null
    pending?.abort()
  }, [])
  const selected = AI_MODELS.find(model => model.id === selectedModel) ?? AI_MODELS[0]

  const sendMessage = useCallback(async () => {
    const text = input.trim()
    if (!text || active.current) return
    if (!ownerId) { setNotice('Connecte-toi pour discuter avec AKASHA.'); return }
    const controller = new AbortController()
    active.current = controller
    const isCurrent = () => active.current === controller && useAuthStore.getState().user?.id === ownerId
    const messageId = `user-${++nextId.current}`
    const replyId = `reply-${messageId}`
    const userMsg: ChatMessage = { id: messageId, role: 'user', content: text, complete: false }
    const turns = [...messages.filter(message => message.complete), userMsg].map(({ role, content }) => ({ role, content }))
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, 120_000)
    hapticLight()
    setMessages(previous => [...previous, userMsg])
    setInput('')
    setNotice('')
    setLoading(true)
    try {
      const { data: { session } } = await awaitChatOperation(supabase.auth.getSession(), controller.signal)
      if (!session || session.user.id !== ownerId || !isCurrent()) {
        throw new ChatStreamError('Reconnecte-toi pour discuter avec AKASHA.')
      }
      let reply = ''
      await awaitChatOperation(sendMobileChat({
        appUrl: process.env.EXPO_PUBLIC_APP_URL, accessToken: session.access_token,
        model: selectedModel, conversationId: conversationId.current, messages: turns, signal: controller.signal,
        onEvent: event => {
          if (!isCurrent() || controller.signal.aborted) return
          if (event.conversationId) conversationId.current = event.conversationId
          if (!event.text) return
          const first = !reply
          reply += event.text
          const message: ChatMessage = { id: replyId, role: 'assistant', content: reply, complete: false }
          setMessages(previous => first ? [...previous, message] : previous.map(m => m.id === replyId ? message : m))
        },
      }, expoFetch), controller.signal)
      if (isCurrent()) setMessages(previous => previous.map(m => m.id === messageId || m.id === replyId ? { ...m, complete: true } : m))
    } catch (error) {
      if (isCurrent() && (!controller.signal.aborted || timedOut)) {
        setNotice(timedOut ? 'Le délai de réponse est dépassé. Le texte déjà reçu est conservé.'
          : error instanceof ChatStreamError ? error.message : 'La connexion a été interrompue. Réessaie dans quelques instants.')
      }
    } finally {
      clearTimeout(timer)
      if (isCurrent()) setLoading(false)
      if (active.current === controller) active.current = null
    }
  }, [input, messages, selectedModel, ownerId])

  const renderMessage = useCallback(({ item }: { item: ChatMessage }) => (
    <View
      className={`mx-4 mb-3 p-4 rounded-2xl max-w-[85%] ${
        item.role === 'user' ? 'self-end bg-cyan/10 border border-cyan/20' : 'self-start bg-white/5 border border-white/[0.06]'
      }`}
    >
      <Text
        className={`text-base ${item.role === 'user' ? 'text-cyan' : 'text-white'}`}
        style={{ fontFamily: 'DMSans_400Regular' }}
        testID={item.role === 'assistant' && item.complete ? 'chat-assistant-complete' : undefined}
        selectable
      >
        {item.content}
      </Text>
    </View>
  ), [])

  return (
    <SafeAreaView className="flex-1 bg-void" edges={['top']}>
      {/* Header */}
      <View className="flex-row items-center justify-between px-5 py-3 border-b border-white/[0.06]">
        <Text className="text-white text-xl" style={{ fontFamily: 'SpaceGrotesk_700Bold' }}>
          Chat IA
        </Text>
        <View className="flex-row bg-white/5 rounded-lg overflow-hidden">
          {AI_MODELS.map((m) => (
            <TouchableOpacity
              key={m.id}
              testID={`model-${m.id}`}
              accessibilityLabel={m.name}
              accessibilityState={{ selected: selectedModel === m.id, disabled: loading }}
              disabled={loading}
              onPress={() => { hapticLight(); setSelectedModel(m.id) }}
              className={`px-3 py-2 ${selectedModel === m.id ? 'bg-white/10' : ''}`}
            >
              <Text
                className="text-xs"
                style={{
                  fontFamily: 'DMSans_700Bold',
                  color: selectedModel === m.id ? m.color : COLORS.gray[500],
                }}
              >
                {m.badge}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <Text className="px-5 py-1 text-gray-400 text-sm">{selected.name} · {selected.provider}</Text>

      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
      >
        {messages.length === 0 ? (
          <View className="flex-1 items-center justify-center px-10">
            <Ionicons name="sparkles" size={48} color={COLORS.cyan} />
            <Text className="text-white text-xl text-center mt-4 mb-2" style={{ fontFamily: 'SpaceGrotesk_700Bold' }}>
              Comment puis-je t'aider ?
            </Text>
            <Text className="text-gray-400 text-center text-sm" style={{ fontFamily: 'DMSans_400Regular' }}>
              Pose-moi n'importe quelle question. Je suis AKASHA, ton assistant multi-expert.
            </Text>
          </View>
        ) : (
          <FlatList
            ref={flatListRef}
            data={messages}
            renderItem={renderMessage}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ paddingVertical: 16 }}
            onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: true })}
          />
        )}

        {notice ? <Text accessibilityRole="alert" className="mx-4 mb-2 text-white">{notice}</Text> : null}

        {/* Input */}
        <View className="flex-row items-end px-4 py-3 border-t border-white/[0.06] bg-void">
          <TextInput
            testID="chat-input"
            value={input}
            onChangeText={setInput}
            placeholder="Ecris ton message..."
            placeholderTextColor={COLORS.gray[500]}
            multiline
            maxLength={4000}
            className="flex-1 bg-white/5 rounded-2xl px-4 py-3 text-white text-base mr-3 max-h-32 border border-white/[0.06]"
            style={{ fontFamily: 'DMSans_400Regular' }}
          />
          <TouchableOpacity
            testID="send-btn"
            onPress={sendMessage}
            disabled={!input.trim() || loading}
            className="w-12 h-12 rounded-full items-center justify-center"
            style={{ backgroundColor: input.trim() ? COLORS.cyan : 'rgba(255,255,255,0.05)' }}
          >
            {loading ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Ionicons name="arrow-up" size={20} color={input.trim() ? '#fff' : COLORS.gray[500]} />
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
