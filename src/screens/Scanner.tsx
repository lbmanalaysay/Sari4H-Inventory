import { CameraView, useCameraPermissions } from 'expo-camera';
import React, { useRef, useState } from 'react';
import { Modal, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../app-context';
import { Btn, T } from '../ui';

export function Scanner({ onCode, onClose }: { onCode(code: string): void; onClose(): void }) {
  const { colors, feedback } = useApp();
  const [permission, request] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const done = useRef(false); // the camera reports the same code many times; use only the first
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, padding: 16, gap: 12 }}>
        <T size={26} bold>Point at the barcode</T>
        <View style={{ flex: 1, borderRadius: 16, overflow: 'hidden', justifyContent: 'center' }}>
          {permission?.granted ? (
            <CameraView style={{ flex: 1 }} facing="back" enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'itf14', 'qr'] }}
              onBarcodeScanned={({ data }) => {
                if (done.current || !data) return;
                done.current = true;
                feedback();
                onCode(data);
              }} />
          ) : (
            <View style={{ gap: 12 }}>
              <T>The camera is needed to scan barcodes. If the button does nothing, allow the camera in the phone settings.</T>
              <Btn kind="accent" label="Allow camera" onPress={() => { request(); }} />
            </View>
          )}
        </View>
        {permission?.granted ? <Btn kind={torch ? 'picked' : 'plain'} label={torch ? 'Light: On' : 'Light: Off'} onPress={() => setTorch(!torch)} /> : null}
        <Btn label="Cancel" height={64} onPress={onClose} />
      </SafeAreaView>
    </Modal>
  );
}
