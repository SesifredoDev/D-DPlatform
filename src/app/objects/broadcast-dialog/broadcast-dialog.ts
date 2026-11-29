import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatListModule } from '@angular/material/list';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTabsModule } from '@angular/material/tabs';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { MarkdownComponent } from 'ngx-markdown';
import { VaultMapComponent } from '../../shared/components/vault-map/vault-map.component';
import { BroadcastContentPart, broadcastMapsAsImages, splitBroadcastContent } from '../../shared/services/ObsidianVault/broadcast-map';

import { ServerService } from '../../shared/services/server/server';
import { IChannel } from '../../shared/models/server/channel.model';
import { Message, Attachment } from '../../shared/services/message/message';
import { Video } from '../../shared/services/video/video';
import { FileService } from '../../shared/services/file/file';
import { UserService } from '../../shared/services/user/user';
import { AuthService } from '../../shared/services/auth/auth';
import { MediaKind, MediaPlaybackService, mediaKindOf } from '../../shared/services/media/media-playback.service';
import { ObsidianVaultService } from '../../shared/services/ObsidianVault/obsidian-vault-service';
import { CrossWindowFeaturesService } from '../../shared/services/window-state/cross-window-features.service';
import { DomSanitizer, SafeHtml, SafeUrl } from '@angular/platform-browser';
import type { BroadcastData, BroadcastEmbeddedFile, UploadedBroadcastAsset, BroadcastProcessingContext } from '../../shared/models/objects/broadcast-dialog/broadcast-dialog.model';
export type { BroadcastData, BroadcastEmbeddedFile } from '../../shared/models/objects/broadcast-dialog/broadcast-dialog.model';

type BroadcastNoteAction = 'none' | 'current' | 'new';
/** Placeholder URL of a file attached to a broadcast (see ObsidianBroadcastService). */
const BROADCAST_FILE_TOKEN = /broadcast-file:\/\/[0-9a-f-]+/gi;
/** What to do with an attached audio or video file. */
type MediaPlaybackChoice = 'none' | 'local' | 'call';

@Component({
  selector: 'app-broadcast-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatCheckboxModule,
    MatListModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTabsModule,
    MatFormFieldModule,
    MatInputModule,
    MatRadioModule,
    MarkdownComponent,
    VaultMapComponent
  ],
  templateUrl: './broadcast-dialog.html',
  styleUrls: ['./broadcast-dialog.scss']
})
export class BroadcastDialog implements OnInit {
  imagePreview: SafeUrl | null = null;
  textPreview: string | null = null;
  htmlPreview: SafeHtml | null = null;
  /**
   * Formatted broadcasts (notes, maps, calendars…): the Markdown as players will see it, with
   * attached files shown from local object URLs until they're uploaded.
   */
  markdownPreview: string | null = null;
  /** `markdownPreview` split into Markdown and interactive maps. */
  previewParts: BroadcastContentPart[] = [];
  private previewObjectUrls: string[] = [];
  draftText: string = '';
  selectedFilename: string | null = null;
  selectedFileContentType: string | null = null;
  selectedFileIsImage: boolean = false;
  selectedFileIsAudio: boolean = false;
  selectedFileIsVideo: boolean = false;
  /** Object URL for previewing an attached audio or video file. */
  mediaPreviewUrl: SafeUrl | null = null;
  private mediaPreviewObjectUrl: string | null = null;
  mediaPlayback: MediaPlaybackChoice = 'none';

  textChannels: IChannel[] = [];
  selectedChannels: string[] = [];

  serverMembers: any[] = [];
  selectedMembers: string[] = [];

  broadcastToCall: boolean = false;
  broadcastToVtt: boolean = false;
  setTemporaryAtmosphereBackground: boolean = false;
  setVttBackground: boolean = false;

  isCallActive: boolean = false;
  isVttActive: boolean = false;
  uploading: boolean = false;
  uploadProgress: number = 0;

  hasFile: boolean = false;
  hasText: boolean = false;
  hasHtml: boolean = false;
  hasImageUrl: boolean = false;

  currentServerId: string | null = null;
  currentUserId: string | null = null;
  currentUserName: string = 'Unknown Player';
  readonly isComposerMode: boolean;
  notesAction: BroadcastNoteAction = 'none';
  notesVaultName: string | null = null;
  notesPermissionGranted: boolean = false;
  notesLoading: boolean = false;
  notesError: string = '';
  currentSessionNotePath: string = '';
  newBroadcastNotePath: string = '';

  constructor(
    @Inject(MAT_DIALOG_DATA) public data: BroadcastData,
    private dialogRef: MatDialogRef<BroadcastDialog>,
    private serverService: ServerService,
    private messageService: Message,
    private videoService: Video,
    private fileService: FileService,
    private userService: UserService,
    private authService: AuthService,
    private mediaPlaybackService: MediaPlaybackService,
    private obsidianVaultService: ObsidianVaultService,
    private sanitizer: DomSanitizer,
    private crossWindowFeatures: CrossWindowFeaturesService
  ) {
    this.isComposerMode = !!data.composeMode;
    // The call and VTT session may be running in another app window; use what any window has.
    const featuresSubscription = this.crossWindowFeatures.features$.subscribe(features => {
      this.isCallActive = features.callConnected;
      this.isVttActive = features.vttConnected;
    });
    this.dialogRef.afterClosed().subscribe(() => {
      featuresSubscription.unsubscribe();
      this.releaseMediaPreview();
      this.previewObjectUrls.forEach(url => URL.revokeObjectURL(url));
    });
    this.currentUserId = this.authService.getCurrentUserId();

    if (data.file) {
      this.setFilePreview(data.file);
    } else if (data.imageUrl) {
      this.hasImageUrl = true;
      this.imagePreview = this.sanitizer.bypassSecurityTrustUrl(data.imageUrl);
      this.selectedFilename = data.filename || 'image';
      this.selectedFileContentType = 'image';
      this.selectedFileIsImage = true;
    }

    if (data.text) {
      this.hasText = true;
      this.textPreview = data.text;
      this.draftText = data.text;
    }

    if (data.htmlContent) {
      this.hasHtml = true;
      this.htmlPreview = this.sanitizer.bypassSecurityTrustHtml(data.htmlContent);
    }

    if (data.text && data.preferTextForBroadcast && !this.isComposerMode) {
      this.markdownPreview = this.previewMarkdown(data.text);
      this.previewParts = splitBroadcastContent(this.markdownPreview);
    }
  }

  /** The text with `broadcast-file://` tokens pointing at local previews of the attached files. */
  private previewMarkdown(text: string): string {
    const urls = new Map<string, string>();
    for (const embedded of this.data.embeddedFiles || []) {
      const url = URL.createObjectURL(embedded.file);
      this.previewObjectUrls.push(url);
      urls.set(embedded.tokenUrl, url);
    }
    return text.replace(BROADCAST_FILE_TOKEN, token => urls.get(token) ?? token);
  }

  get hasContent(): boolean {
    return this.hasFile || this.hasImageUrl || this.hasText || this.hasHtml;
  }

  get hasImageContentForVtt(): boolean {
    return this.hasImageUrl || (this.hasFile && this.selectedFileIsImage) || this.hasEmbeddedImageContent();
  }

  get hasCallOverlayContent(): boolean {
    return this.hasText || this.hasHtml || this.hasImageContentForVtt;
  }

  /** The attached file is music or video (it can be played as well as sent). */
  get selectedMediaKind(): MediaKind | null {
    if (!this.hasFile) return null;
    return this.selectedFileIsVideo ? 'video' : this.selectedFileIsAudio ? 'audio' : null;
  }

  get hasCallBroadcastContent(): boolean {
    return this.hasCallOverlayContent;
  }

  get mediaCallTitle(): string {
    if (this.selectedMediaKind === 'audio' && !this.canControlCallAudioPlayback) return 'Request it on the call';
    return 'Play it on the call';
  }

  get mediaCallDescription(): string {
    if (!this.isCallActive) return 'Join a call to play this for everyone.';
    if (this.selectedMediaKind === 'video') return 'Everyone on the call watches it together. You control play, pause and seeking.';
    return this.canControlCallAudioPlayback
      ? 'Plays through the call’s music player for everyone.'
      : 'Sends it to the DM’s music requests.';
  }

  /** Only "play just for me" is chosen: nothing is sent anywhere. */
  get isLocalPlaybackOnly(): boolean {
    return this.mediaPlayback === 'local' &&
      !this.broadcastToCall &&
      !this.broadcastToVtt &&
      !this.setTemporaryAtmosphereBackground &&
      !this.setVttBackground &&
      this.selectedChannels.length === 0 &&
      this.selectedMembers.length === 0 &&
      !this.canAddToBroadcastNotes;
  }

  get canControlCallAudioPlayback(): boolean {
    return this.serverService.canUserDm(this.serverService.getCurrentServer(), this.currentUserId);
  }

  get callBroadcastTitle(): string {
    return 'Broadcast to Call';
  }

  get callBroadcastDescription(): string {
    return 'Display this content on everyone\'s screen in the active video call.';
  }

  get canSetVttBackground(): boolean {
    return this.hasImageContentForVtt && this.crossWindowFeatures.features.canSetVttBackground;
  }

  get canAddToBroadcastNotes(): boolean {
    if (!this.hasContent || !this.currentServerId) {
      return false;
    }

    if (this.notesAction === 'current') {
      return !!this.currentSessionNotePath;
    }

    if (this.notesAction === 'new') {
      return !!this.buildBroadcastNotePath(this.newBroadcastNotePath);
    }

    return false;
  }

  get canUseBroadcastNotes(): boolean {
    return !!this.currentServerId;
  }

  ngOnInit() {
    const currentServer = this.serverService.getCurrentServer();
    if (currentServer) {
      this.currentServerId = currentServer._id;
      this.textChannels = currentServer.channels.filter(c => c.type === 'text');

      this.userService.getMe().subscribe(me => {
        this.currentUserId = me._id;
        this.currentUserName = me.username || this.currentUserName;
        this.serverMembers = (currentServer.members || []).filter((m: any) => m.user._id !== me._id);
      });
    }

    this.crossWindowFeatures.refresh();
    this.currentSessionNotePath = this.getRememberedSessionNotePath();
    this.newBroadcastNotePath = this.getDefaultBroadcastNotePath();
    void this.refreshBroadcastNotesVaultState();
  }

  canBroadcast() {
    const canBroadcastToCall = this.hasCallBroadcastContent && this.isCallActive && this.broadcastToCall;
    const canBroadcastToVtt = this.hasImageContentForVtt && this.isVttActive && this.broadcastToVtt;
    const canSetTemporaryAtmosphere = this.hasImageContentForVtt && this.isCallActive && this.setTemporaryAtmosphereBackground;
    const canSetVttBackground = this.canSetVttBackground && this.setVttBackground;
    const canBroadcastToTextChannels = this.hasContent && this.selectedChannels.length > 0;
    const canBroadcastToWhispers = this.hasContent && this.selectedMembers.length > 0;
    const canPlayMedia = !!this.selectedMediaKind &&
      (this.mediaPlayback === 'local' || (this.mediaPlayback === 'call' && this.isCallActive));
    return canBroadcastToCall ||
      canPlayMedia ||
      canBroadcastToVtt ||
      canSetTemporaryAtmosphere ||
      canSetVttBackground ||
      canBroadcastToTextChannels ||
      canBroadcastToWhispers ||
      this.canAddToBroadcastNotes;
  }

  onDraftTextChange(value: string) {
    this.draftText = value;
    const hasDraftText = value.trim().length > 0;
    this.data.text = hasDraftText ? value : undefined;
    this.textPreview = hasDraftText ? value : null;
    this.hasText = hasDraftText;
  }

  onNotesActionChange(value: BroadcastNoteAction) {
    this.notesAction = value;
    this.notesError = '';
    if (value === 'new' && !this.newBroadcastNotePath.trim()) {
      this.newBroadcastNotePath = this.getDefaultBroadcastNotePath();
    }
  }

  async attachBroadcastNotesVault() {
    await this.ensureBroadcastNotesVault(true);
  }

  onComposerFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    this.data.file = file;
    this.data.filename = file.name;
    this.data.imageUrl = undefined;
    this.hasImageUrl = false;
    this.setFilePreview(file);
    if (!this.hasImageContentForVtt) {
      this.broadcastToVtt = false;
      this.setTemporaryAtmosphereBackground = false;
      this.setVttBackground = false;
    }
    input.value = '';
  }

  clearComposerFile() {
    this.data.file = undefined;
    this.data.filename = undefined;
    this.data.imageUrl = undefined;
    this.hasFile = false;
    this.hasImageUrl = false;
    this.selectedFilename = null;
    this.selectedFileContentType = null;
    this.selectedFileIsImage = false;
    this.selectedFileIsAudio = false;
    this.selectedFileIsVideo = false;
    this.mediaPlayback = 'none';
    this.releaseMediaPreview();
    this.imagePreview = null;
    const hasRemainingImageContent = this.hasImageContentForVtt;
    this.broadcastToVtt = hasRemainingImageContent && this.broadcastToVtt;
    this.setTemporaryAtmosphereBackground = hasRemainingImageContent && this.setTemporaryAtmosphereBackground;
    this.setVttBackground = hasRemainingImageContent && this.setVttBackground;
  }

  async broadcast() {
    console.log('[BroadcastDialog] Starting broadcast', { data: this.data });
    const mediaKind = this.selectedMediaKind;
    if (mediaKind && this.data.file && this.mediaPlayback === 'local') {
      this.mediaPlaybackService.playLocal(this.data.file, this.data.file.name, mediaKind);
      if (this.isLocalPlaybackOnly) {
        this.dialogRef.close();
        return;
      }
    }
    this.uploading = true;
    this.uploadProgress = 0;
    try {
      let finalMessageContent: string = '';
      const context = this.createProcessingContext();

      // 1. Pre-upload explicitly embedded files
      await this.uploadEmbeddedFiles(context);

      // 2. Handle primary File if present
      if (this.data.file) {
        console.log('[BroadcastDialog] Handling primary file', this.data.file.name);
        const uploaded = await this.uploadFile(this.data.file);
        if (this.isImageContentType(uploaded.contentType)) {
          context.standaloneImageForCallVtt = uploaded.url;
        }
        if (mediaKind) {
          context.mediaForCall = uploaded;
        }
        this.addAttachment(context, uploaded);
        const uploadedMarkdown = this.formatUploadedAssetForMessage(uploaded);

        if (!this.data.text && !this.data.htmlContent) {
          finalMessageContent = uploadedMarkdown;
        } else {
          finalMessageContent = `${uploadedMarkdown}\n\n`;
        }
      }

      // 3. Process Content (HTML or Markdown or Standalone Image)
      let contentResult = '';
      if (this.data.preferTextForBroadcast && this.data.text) {
        console.log('[BroadcastDialog] Processing preferred Markdown text content');
        contentResult = await this.rewriteMarkdownImages(this.data.text, context);
      } else if (this.data.htmlContent) {
        console.log('[BroadcastDialog] Processing HTML content');
        contentResult = await this.processHtmlContent(this.data.htmlContent, context);
      } else if (this.data.text) {
        console.log('[BroadcastDialog] Processing Markdown text content');
        contentResult = await this.rewriteMarkdownImages(this.data.text, context);
      } else if (this.data.imageUrl && !this.data.file) {
        console.log('[BroadcastDialog] Processing standalone image URL content', this.data.imageUrl);
        const asset = await this.processImageReference(this.data.imageUrl, this.data.filename || 'image', context);
        context.standaloneImageForCallVtt = asset.url;
        contentResult = this.formatMarkdownImage(asset.filename, asset.url);
      }

      finalMessageContent += contentResult;
      finalMessageContent = finalMessageContent.replace(/\n{3,}/g, '\n\n').trim();
      context.textForCall = contentResult;
      console.log('[BroadcastDialog] Final content compiled', { finalMessageContent, contextAttachments: context.attachments.length });

      if (this.canAddToBroadcastNotes) {
        // Notes only show Markdown: interactive maps go in as their image.
        await this.writeBroadcastToNotes(broadcastMapsAsImages(finalMessageContent));
      }

      // 4. Send to Text Channels
      if (this.selectedChannels.length > 0) {
        for (const channelId of this.selectedChannels) {
          console.log(`[BroadcastDialog] Sending message to channel ${channelId}`);
          await this.messageService.sendMessage(channelId, finalMessageContent, undefined, context.attachments).toPromise();
        }
      }

      // 4b. Send to Whispers
      if (this.selectedMembers.length > 0 && this.currentServerId) {
        for (const memberId of this.selectedMembers) {
           console.log(`[BroadcastDialog] Initiating whisper for member ${memberId}`);
           const channel: any = await this.serverService.getOrCreateWhisperChannel(this.currentServerId, memberId).toPromise();
           if (channel && channel._id) {
             console.log(`[BroadcastDialog] Sending whisper to channel ${channel._id}`);
             await this.messageService.sendMessage(channel._id, finalMessageContent, undefined, context.attachments).toPromise();
           }
        }
      }

      // 5. Call Broadcast
      if (mediaKind && context.mediaForCall && this.mediaPlayback === 'call' && this.isCallActive) {
        console.log('[BroadcastDialog] Playing media on the call');
        await this.crossWindowFeatures.run({
          type: 'call-media',
          url: context.mediaForCall.url,
          filename: context.mediaForCall.filename || this.data.filename || 'Broadcast media',
          kind: mediaKind
        });
      }

      if (this.broadcastToCall && this.isCallActive) {
        if (context.textForCall) {
          console.log('[BroadcastDialog] Broadcasting overlay text');
          await this.crossWindowFeatures.run({ type: 'call-overlay-text', text: context.textForCall });
        } else if (context.standaloneImageForCallVtt) {
          console.log('[BroadcastDialog] Broadcasting overlay image');
          await this.crossWindowFeatures.run({ type: 'call-overlay-image', url: context.standaloneImageForCallVtt });
        }
      }

      // 6. Temporary Call Atmosphere Background
      const imageForVtt = context.standaloneImageForCallVtt || context.embeddedImageForVtt;
      if (this.setTemporaryAtmosphereBackground && this.isCallActive && imageForVtt) {
        console.log('[BroadcastDialog] Setting temporary atmosphere background', imageForVtt);
        await this.crossWindowFeatures.run({ type: 'call-atmosphere', url: imageForVtt });
      }

      // 7. VTT Background Broadcast
      if (this.setVttBackground && imageForVtt) {
        console.log('[BroadcastDialog] Setting VTT background from broadcast', imageForVtt);
        await this.crossWindowFeatures.run({ type: 'vtt-background', url: imageForVtt });
      }

      // 8. VTT Token Broadcast
      if (this.broadcastToVtt && this.isVttActive && imageForVtt) {
        console.log('[BroadcastDialog] Adding token to VTT', imageForVtt);
        await this.crossWindowFeatures.run({
          type: 'vtt-token',
          name: this.data.filename || 'broadcast-item',
          icon: imageForVtt
        });
      }

      this.dialogRef.close();
    } catch (error) {
      if (this.notesAction !== 'none' && !this.notesError) {
        this.notesError = 'Unable to add broadcast to notes.';
      }
      console.error('[BroadcastDialog] Broadcast failed', error);
    } finally {
      this.uploading = false;
    }
  }

  private createProcessingContext(): BroadcastProcessingContext {
    return {
      attachments: [],
      embeddedFileMap: new Map((this.data.embeddedFiles || []).map(file => [file.tokenUrl, file.file])),
      uploadedEmbeddedFiles: new Map<string, UploadedBroadcastAsset>(),
      uploadedBlobImageIndex: 0
    };
  }

  private async processImageReference(url: string, alt: string, context: BroadcastProcessingContext): Promise<UploadedBroadcastAsset> {
    console.log(`[BroadcastDialog] Processing image ref: ${url} (alt: ${alt})`);

    // 1. Check if it's a pre-uploaded embedded file
    if (context.embeddedFileMap.has(url)) {
      const uploaded = context.uploadedEmbeddedFiles.get(url);
      if (uploaded) {
        console.log(`[BroadcastDialog] Found pre-uploaded file for token: ${url} -> ${uploaded.url}`);
        this.markEmbeddedImageForVtt(context, uploaded.url);
        return uploaded;
      }
    }

    // 2. Check if it's a blob URL that needs uploading
    if (url.startsWith('blob:')) {
      console.log(`[BroadcastDialog] Uploading blob URL: ${url}`);
      const filename = alt?.trim() || this.nextGeneratedImageName(context);
      const uploaded = await this.uploadBlobImage(url, filename);
      console.log(`[BroadcastDialog] Blob upload complete: ${uploaded.url}`);
      this.markEmbeddedImageForVtt(context, uploaded.url);
      this.addAttachment(context, uploaded);
      return uploaded;
    }

    // 3. Otherwise, normalize and return existing URL
    const asset: UploadedBroadcastAsset = {
      url: this.normalizeFileUrl(url),
      filename: alt || 'image',
      contentType: 'image/png'
    };
    console.log(`[BroadcastDialog] Using existing URL: ${asset.url}`);
    this.markEmbeddedImageForVtt(context, asset.url);
    return asset;
  }

  private async rewriteMarkdownImages(text: string, context: BroadcastProcessingContext): Promise<string> {
    const markdownImageRegex = /!\[(.*?)\]\(([^)]+)\)/g;
    const matches = Array.from(text.matchAll(markdownImageRegex));
    let result = '';
    let lastIndex = 0;

    for (const match of matches) {
      result += text.slice(lastIndex, match.index);
      const [fullMatch, alt, url] = match;
      const asset = await this.processImageReference(url, alt, context);
      result += this.formatMarkdownImage(asset.filename, asset.url);
      lastIndex = (match.index || 0) + fullMatch.length;
    }

    result += text.slice(lastIndex);
    return this.replaceFileTokens(result, context);
  }

  /** Points links to attached files (music, PDFs… in `[name](broadcast-file://…)`) at their uploads. */
  private replaceFileTokens(text: string, context: BroadcastProcessingContext): string {
    return text.replace(BROADCAST_FILE_TOKEN, token => {
      const uploaded = context.uploadedEmbeddedFiles.get(token);
      if (!uploaded) return token;
      // An interactive map's image can also go to the VTT or the call background.
      if (this.isImageContentType(uploaded.contentType)) this.markEmbeddedImageForVtt(context, uploaded.url);
      return this.encodeMarkdownUrl(uploaded.url);
    });
  }

  private async processHtmlContent(htmlContent: string, context: BroadcastProcessingContext): Promise<string> {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlContent, 'text/html');

    const imgs = Array.from(doc.querySelectorAll('img'));
    console.log(`[BroadcastDialog] HTML parser found ${imgs.length} images`);
    for (const img of imgs) {
      const src = img.getAttribute('src');
      if (!src) continue;
      const alt = img.getAttribute('alt') || 'image';

      const asset = await this.processImageReference(src, alt, context);
        img.replaceWith(doc.createTextNode(this.formatMarkdownImage(asset.filename, asset.url)));
    }

    // Convert common HTML elements to Markdown
    doc.querySelectorAll('strong, b').forEach(el => el.replaceWith(`**${el.textContent}**`));
    doc.querySelectorAll('em, i').forEach(el => el.replaceWith(`*${el.textContent}*`));
    doc.querySelectorAll('h1').forEach(el => el.replaceWith(`\n# ${el.textContent}\n`));
    doc.querySelectorAll('h2').forEach(el => el.replaceWith(`\n## ${el.textContent}\n`));
    doc.querySelectorAll('h3').forEach(el => el.replaceWith(`\n### ${el.textContent}\n`));
    doc.querySelectorAll('li').forEach(el => el.replaceWith(`\n- ${el.textContent}`));

    let html = doc.body.innerHTML;
    html = html.replace(/<p.*?>/gi, '\n').replace(/<\/p>/gi, '\n')
      .replace(/<div.*?>/gi, '\n').replace(/<\/div>/gi, '\n')
      .replace(/<br.*?>/gi, '\n');

    // Tags out, then entities back to characters (text such as "Fish & Chips" arrives as "&amp;").
    const text = new DOMParser().parseFromString(html.replace(/<[^>]+>/g, ''), 'text/html').documentElement.textContent ?? '';
    return this.replaceFileTokens(text, context).trim();
  }

  private async uploadFile(file: File, filenameSuggestion?: string): Promise<UploadedBroadcastAsset> {
    const finalFile = filenameSuggestion && filenameSuggestion !== file.name
      ? new File([file], filenameSuggestion, { type: file.type })
      : file;

    const uploaded = await this.fileService.uploadFileInChunks(finalFile, (progress) => {
      this.uploadProgress = progress;
    });

    return {
      url: uploaded.url,
      filename: uploaded.filename,
      contentType: uploaded.contentType
    };
  }

  private async uploadBlobImage(blobUrl: string, filenameSuggestion: string): Promise<UploadedBroadcastAsset> {
    const response = await fetch(blobUrl);
    const blob = await response.blob();
    const extension = blob.type.split('/')[1] || 'png';
    const filename = filenameSuggestion.includes('.') ? filenameSuggestion : `${filenameSuggestion}-${Date.now()}.${extension}`;
    const file = new File([blob], filename, { type: blob.type });
    return this.uploadFile(file);
  }

  private normalizeFileUrl(url: string): string {
    return this.fileService.resolveFileUrl(url);
  }

  private markEmbeddedImageForVtt(context: BroadcastProcessingContext, url: string) {
    if (!context.embeddedImageForVtt) {
      context.embeddedImageForVtt = url;
    }
  }

  private addAttachment(context: BroadcastProcessingContext, asset: UploadedBroadcastAsset) {
    context.attachments.push({
      url: asset.url,
      name: asset.filename,
      filename: asset.filename,
      contentType: asset.contentType
    });
  }

  private nextGeneratedImageName(context: BroadcastProcessingContext): string {
    context.uploadedBlobImageIndex += 1;
    return `image-${context.uploadedBlobImageIndex}`;
  }

  private async writeBroadcastToNotes(content: string) {
    const serverId = this.currentServerId;
    if (!serverId) {
      this.notesError = 'Open a server before adding broadcasts to notes.';
      throw new Error(this.notesError);
    }

    const hasVault = await this.ensureBroadcastNotesVault();
    if (!hasVault) {
      throw new Error(this.notesError || 'Vault access is required.');
    }

    const noteContent = this.buildBroadcastNoteContent(content);
    if (this.notesAction === 'current') {
      if (!this.currentSessionNotePath) {
        this.notesError = 'Select a current session note first.';
        throw new Error(this.notesError);
      }

      const current = await this.obsidianVaultService.readFile(serverId, this.currentSessionNotePath);
      const next = this.appendMarkdownSection(current, noteContent);
      await this.obsidianVaultService.writeFile(serverId, this.currentSessionNotePath, next);
      this.notifySessionNoteUpdated(this.currentSessionNotePath, { appendedContent: noteContent });
      return;
    }

    const path = this.buildBroadcastNotePath(this.newBroadcastNotePath);
    if (!path) {
      this.notesError = 'Enter a note name.';
      throw new Error(this.notesError);
    }

    const title = this.getBroadcastNoteTitle(path);
    const fullContent = [
      '---',
      `title: ${title}`,
      'tags:',
      '  - broadcast',
      `date: ${this.getBroadcastNoteDate()}`,
      '---',
      '',
      `# ${title}`,
      '',
      noteContent.trim(),
      ''
    ].join('\n');

    await this.obsidianVaultService.writeFile(serverId, path, fullContent);
    this.rememberSessionNotePath(path);
    this.currentSessionNotePath = path;
    this.notifySessionNoteUpdated(path, { content: fullContent, select: true });
  }

  private async refreshBroadcastNotesVaultState() {
    if (!this.currentServerId) {
      return;
    }

    try {
      const handle = await this.obsidianVaultService.getVaultHandle(this.currentServerId);
      this.notesVaultName = handle?.name || null;
      this.notesPermissionGranted = !!handle && await this.obsidianVaultService.hasPermission(this.currentServerId);
    } catch {
      this.notesVaultName = null;
      this.notesPermissionGranted = false;
    }
  }

  private async ensureBroadcastNotesVault(forceAttach: boolean = false): Promise<boolean> {
    if (!this.currentServerId) {
      this.notesError = 'Open a server before adding broadcasts to notes.';
      return false;
    }

    this.notesLoading = true;
    this.notesError = '';

    try {
      let handle = await this.obsidianVaultService.getVaultHandle(this.currentServerId);
      if (!handle || forceAttach) {
        if (!this.obsidianVaultService.isFileSystemApiSupported()) {
          this.notesError = 'Local vault access needs a Chromium browser.';
          return false;
        }

        this.notesVaultName = await this.obsidianVaultService.attachVaultToServer(this.currentServerId);
        handle = await this.obsidianVaultService.getVaultHandle(this.currentServerId);
      }

      if (!handle) {
        this.notesError = 'Attach a vault folder to add broadcasts to notes.';
        return false;
      }

      this.notesVaultName = handle.name;
      this.notesPermissionGranted = await this.obsidianVaultService.hasPermission(this.currentServerId);
      if (!this.notesPermissionGranted) {
        this.notesPermissionGranted = await this.obsidianVaultService.requestPermission(handle);
      }

      if (!this.notesPermissionGranted) {
        this.notesError = 'Vault access is required for notes.';
      }

      return this.notesPermissionGranted;
    } catch (error) {
      this.notesError = 'Unable to set vault folder.';
      console.error('[BroadcastDialog] Failed to prepare notes vault', error);
      return false;
    } finally {
      this.notesLoading = false;
    }
  }

  private buildBroadcastNoteContent(content: string): string {
    const title = this.getBroadcastNoteTitle(this.data.filename || this.newBroadcastNotePath);
    const lines = [
      `## Broadcast - ${this.getBroadcastNoteDateTime()}`,
      '',
      `**Title:** ${title}`
    ];

    if (this.data.source) {
      lines.push(`**Source:** ${this.data.source}`);
    }

    lines.push('', content || '_No text content._', '');
    return lines.join('\n');
  }

  private appendMarkdownSection(current: string, section: string): string {
    return `${current.trimEnd()}\n\n${section.trim()}\n`;
  }

  private buildBroadcastNotePath(value: string): string | null {
    const normalized = value
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/[<>:"|?*\x00-\x1F]/g, '-');

    if (!normalized) {
      return null;
    }

    return /\.(md|markdown)$/i.test(normalized) ? normalized : `${normalized}.md`;
  }

  private getDefaultBroadcastNotePath(): string {
    const base = this.safeNotePathPart(this.data.filename || this.firstContentLine() || 'Broadcast');
    return `Broadcasts/${base} ${this.getBroadcastNoteDateTimeForPath()}.md`;
  }

  private getBroadcastNoteTitle(pathOrTitle: string): string {
    const name = pathOrTitle.split('/').pop() || pathOrTitle || 'Broadcast';
    return name.replace(/\.(md|markdown)$/i, '').trim() || 'Broadcast';
  }

  private firstContentLine(): string {
    return (this.data.text || this.draftText || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean) || '';
  }

  private safeNotePathPart(value: string): string {
    return value
      .replace(/\.(md|markdown)$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'Broadcast';
  }

  private getBroadcastSessionChannelId(): string {
    return this.data.channelId ||
      this.videoService.currentChannelId ||
      this.crossWindowFeatures.features.callChannelId ||
      '';
  }

  private getSessionNoteStorageKey(): string | null {
    const channelId = this.getBroadcastSessionChannelId();
    if (!this.currentServerId || !channelId) {
      return null;
    }

    return `call-session-note:${this.currentServerId}:${channelId}`;
  }

  private getRememberedSessionNotePath(): string {
    const key = this.getSessionNoteStorageKey();
    if (!key) {
      return '';
    }

    try {
      return localStorage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  private rememberSessionNotePath(path: string) {
    const key = this.getSessionNoteStorageKey();
    if (!key) {
      return;
    }

    try {
      localStorage.setItem(key, path);
    } catch {
      // Non-critical preference.
    }
  }

  private notifySessionNoteUpdated(
    path: string,
    options: { appendedContent?: string; content?: string; select?: boolean } = {}
  ) {
    window.dispatchEvent(new CustomEvent('call-session-note-updated', {
      detail: {
        serverId: this.currentServerId,
        channelId: this.getBroadcastSessionChannelId(),
        path,
        ...options
      }
    }));
  }

  private getBroadcastNoteDate(): string {
    const date = new Date();
    const year = date.getFullYear();
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private getBroadcastNoteDateTime(): string {
    const date = new Date();
    const hours = `${date.getHours()}`.padStart(2, '0');
    const minutes = `${date.getMinutes()}`.padStart(2, '0');
    return `${this.getBroadcastNoteDate()} ${hours}:${minutes}`;
  }

  private getBroadcastNoteDateTimeForPath(): string {
    return this.getBroadcastNoteDateTime().replace(':', '-');
  }

  private setFilePreview(file: File) {
    this.hasFile = true;
    this.selectedFilename = file.name;
    this.selectedFileContentType = file.type || 'unknown file type';
    this.selectedFileIsImage = file.type.startsWith('image/');
    this.selectedFileIsAudio = this.isAudioFile(file);
    this.selectedFileIsVideo = !this.selectedFileIsAudio && mediaKindOf(file.name, file.type) === 'video';
    this.releaseMediaPreview();
    if (this.selectedFileIsAudio || this.selectedFileIsVideo) {
      this.mediaPreviewObjectUrl = URL.createObjectURL(file);
      this.mediaPreviewUrl = this.sanitizer.bypassSecurityTrustUrl(this.mediaPreviewObjectUrl);
    } else {
      this.mediaPlayback = 'none';
    }

    if (!this.selectedFileIsImage) {
      this.imagePreview = null;
      return;
    }

    const reader = new FileReader();
    reader.onload = (e: ProgressEvent<FileReader>) => {
      if (typeof e.target?.result === 'string') {
        this.imagePreview = this.sanitizer.bypassSecurityTrustUrl(e.target.result);
      }
    };
    reader.readAsDataURL(file);
  }

  private formatUploadedAssetForMessage(asset: UploadedBroadcastAsset): string {
    return this.isImageContentType(asset.contentType)
      ? this.formatMarkdownImage(asset.filename, asset.url)
      : `[${asset.filename}](${asset.url})`;
  }

  private formatMarkdownImage(alt: string, url: string): string {
    const safeAlt = alt.replace(/[\[\]\r\n]/g, ' ').trim() || 'Image';
    return `![${safeAlt}](${this.encodeMarkdownUrl(url)})`;
  }

  private encodeMarkdownUrl(url: string): string {
    const trimmed = url.trim();
    if (!trimmed) {
      return trimmed;
    }

    try {
      return this.escapeMarkdownUrlDelimiters(new URL(trimmed, window.location.origin).toString());
    } catch {
      return this.escapeMarkdownUrlDelimiters(encodeURI(trimmed));
    }
  }

  private escapeMarkdownUrlDelimiters(url: string): string {
    return url.replace(/[()]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  private isImageContentType(contentType: string | null | undefined): boolean {
    return !!contentType && contentType.startsWith('image/');
  }

  private isAudioFile(file: File): boolean {
    return mediaKindOf(file.name, file.type) === 'audio';
  }

  private releaseMediaPreview() {
    if (this.mediaPreviewObjectUrl) URL.revokeObjectURL(this.mediaPreviewObjectUrl);
    this.mediaPreviewObjectUrl = null;
    this.mediaPreviewUrl = null;
  }

  private hasEmbeddedImageContent(): boolean {
    const text = this.data.text || this.draftText || '';
    const html = this.data.htmlContent || '';
    const embeddedFiles = this.data.embeddedFiles || [];

    return /!\[[^\]]*\]\([^)]+\)/.test(text) ||
      /<img\s/i.test(html) ||
      embeddedFiles.some(embedded => this.isImageContentType(embedded.file?.type));
  }

  private async uploadEmbeddedFiles(context: BroadcastProcessingContext) {
    console.log(`[BroadcastDialog] Pre-uploading ${context.embeddedFileMap.size} embedded files`);
    for (const [tokenUrl, file] of context.embeddedFileMap.entries()) {
      const filenameBase = file.name || this.nextGeneratedImageName(context);
      const uploaded = await this.uploadFile(file, filenameBase);
      context.uploadedEmbeddedFiles.set(tokenUrl, uploaded);
      this.addAttachment(context, uploaded); // Ensure they are added as message attachments
      console.log(`[BroadcastDialog] Pre-upload complete for ${tokenUrl} -> ${uploaded.url}`);
    }
  }
}
